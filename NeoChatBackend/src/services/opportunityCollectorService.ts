import axios from 'axios';
import * as cheerio from 'cheerio';
import {
  archiveExpiredOpportunities,
  findDuplicateBySourceUrl,
  ingestRawOpportunity,
  normalizeSourceUrl,
} from './opportunityService';

export type OpportunitySourceId =
  | 'EMPLOISBURKINA_BF'
  | 'EMPLOIBURKINA'
  | 'OPPORTUNITIES_AFRICA'
  | 'SCHOLARSHIP_REGION'
  | 'REMOTIVE'
  | 'LEFASO'
  | '2IE'
  | 'BURKINA24'
  | 'SIDWAYA'
  | 'APIFY_LINKEDIN'
  | 'APIFY_FACEBOOK'
  | 'APIFY';

export interface OpportunityCandidate {
  rawText: string;
  sourcePlatform: OpportunitySourceId | string;
  sourceUrl?: string;
  label?: string;
}

export interface SourceSyncReport {
  source: string;
  discovered: number;
  attempted: number;
  created: number;
  skippedDuplicate: number;
  skippedExpired: number;
  rejectedByAI: number;
  errors: number;
  errorMessages: string[];
}

export interface OpportunitySyncReport {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  archivedExpired: number;
  totalCreated: number;
  totalDuplicates: number;
  totalRejected: number;
  totalErrors: number;
  sources: SourceSyncReport[];
}

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
};

const FRENCH_MONTHS: Record<string, number> = {
  janv: 0, janvier: 0, jan: 0,
  fev: 1, fevr: 1, fevrier: 1, févr: 1, février: 1,
  mars: 2, mar: 2,
  avr: 3, avril: 3, apr: 3,
  mai: 4, may: 4,
  juin: 5, jun: 5,
  juil: 6, juillet: 6, jul: 6,
  aout: 7, août: 7, aug: 7,
  sept: 8, septembre: 8, sep: 8,
  oct: 9, octobre: 9,
  nov: 10, novembre: 10,
  dec: 11, déc: 11, decembre: 11, décembre: 11,
};

let syncInProgress = false;
let lastSyncReport: OpportunitySyncReport | null = null;
let autoSyncIntervalHandle: NodeJS.Timeout | null = null;

function cleanHtmlToText(html: string): string {
  const $ = cheerio.load(html);
  $('script, style, noscript, iframe, svg').remove();
  return $('body').length ? $('body').text().replace(/\s+/g, ' ').trim() : $.text().replace(/\s+/g, ' ').trim();
}

async function httpGetText(url: string, timeoutMs: number = 12000): Promise<{ text: string; finalUrl: string }> {
  const attemptFetch = async (userAgent: string) => {
    const response = await axios.get<string>(url, {
      headers: {
        ...HTTP_HEADERS,
        'User-Agent': userAgent,
        Accept: '*/*',
        Connection: 'close',
      },
      timeout: timeoutMs,
      responseType: 'text',
      maxRedirects: 5,
    });
    const finalUrl = response.request?.res?.responseUrl || url;
    return {
      text: typeof response.data === 'string' ? response.data : JSON.stringify(response.data),
      finalUrl,
    };
  };

  try {
    return await attemptFetch(HTTP_HEADERS['User-Agent']);
  } catch (err: any) {
    if (/socket hang up|ECONNRESET|ETIMEDOUT/i.test(err?.message || '')) {
      return await attemptFetch('curl/8.5.0');
    }
    throw err;
  }
}

function parseFrenchDate(text: string): Date | null {
  const match = text.match(/(\d{1,2})\s+([a-zéûîôàäëïöü]+)\.?\s+(20\d{2})/i);
  if (!match) return null;
  const day = parseInt(match[1], 10);
  const monthKey = match[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const month = FRENCH_MONTHS[monthKey] ?? FRENCH_MONTHS[match[2].toLowerCase()];
  const year = parseInt(match[3], 10);
  if (month === undefined || isNaN(day) || isNaN(year)) return null;
  return new Date(year, month, day, 23, 59, 59, 999);
}

function isDateBeforeToday(date: Date | null): boolean {
  if (!date) return false;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return date < startOfToday;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isCountryRestrictedOutsideBurkina(text: string): boolean {
  return /\b(for\s+nigerians?\s+only|nigerian\s+students?\s+only|for\s+young\s+nigerians?|us\s+citizens?\s+only|uk\s+residents?\s+only|indian\s+citizens?\s+only|kenyan?\s+citizens?\s+only|ghanaian\s+citizens?\s+only|south\s+african\s+citizens?\s+only|zambia,?\s+zimbabwe\s+and\s+malawi|beit\s+trust)\b/i.test(
    text
  );
}

function isLikelyActiveBurkinaOpportunity(title: string, body: string): boolean {
  const combined = `${title} ${body.slice(0, 800)}`;
  const hasStrongSignal =
    /\b(avis de recrutement|offre de stage|offres? d'emploi|recrute\b|appel [àa] candidatures?|attribution de bourses?|bourses? d'[ée]tudes|concours direct|concours professionnel|concours de recrutement|ouverture des candidatures|appel [àa] bourses?)\b/i.test(
      combined
    );
  if (!hasStrongSignal) return false;

  const isNoiseOrPast =
    /\b(mise en garde|d[ée]menti|faux avis|arnaque|fausses bourses|r[ée]sultats d[ée]finitifs|proclamation des r[ée]sultats|se sont tenues|ont pris fin|loto|tirage|match de football|concours de beaut[ée]|miss)\b/i.test(
      title
    );
  return !isNoiseOrPast;
}

/**
 * 1. EmploisBurkina.bf — Emplois, Stages (cat 19), Concours (cat 20), Bourses (cat 21), Bobo/Ouaga/Provinces
 */
async function collectEmploisBurkinaBf(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const pages = [
    { url: 'https://emploisburkina.bf/', hint: 'EMPLOI / STAGE BURKINA' },
    { url: 'https://emploisburkina.bf/?page=2', hint: 'EMPLOI / STAGE BURKINA' },
    { url: 'https://emploisburkina.bf/category/19', hint: 'STAGE' },
    { url: 'https://emploisburkina.bf/category/20', hint: 'CONCOURS' },
    { url: 'https://emploisburkina.bf/category/21', hint: 'BOURSE' },
  ];

  const buckets: Array<Array<{ url: string; hint: string }>> = [];
  const seenUrls = new Set<string>();

  for (const page of pages) {
    const bucket: Array<{ url: string; hint: string }> = [];
    try {
      const { text } = await httpGetText(page.url);
      const $ = cheerio.load(text);
      $('a[href^="https://emploisburkina.bf/post/"]').each((_, el) => {
        const $el = $(el);
        if ($el.attr('data-exclusive-offer')) return;
        const href = normalizeSourceUrl($el.attr('href'));
        if (href && !seenUrls.has(href)) {
          seenUrls.add(href);
          bucket.push({ url: href, hint: page.hint });
        }
      });
      bucket.sort((a, b) => {
        const idA = parseInt(a.url.split('/').pop() || '0', 10);
        const idB = parseInt(b.url.split('/').pop() || '0', 10);
        return idB - idA;
      });
      if (bucket.length > 0) buckets.push(bucket);
    } catch (err: any) {
      console.warn(`[Collector:EMPLOISBURKINA_BF] Erreur page ${page.url}: ${err.message}`);
    }
  }

  // Round-robin entre accueil, stages, concours et bourses pour maximiser la diversité
  const orderedEntries: Array<{ url: string; hint: string }> = [];
  let idx = 0;
  while (orderedEntries.length < maxItems * 4) {
    let added = false;
    for (const bucket of buckets) {
      if (idx < bucket.length) {
        orderedEntries.push(bucket[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx++;
  }

  const candidates: OpportunityCandidate[] = [];
  let skippedExpired = 0;

  for (const { url: postUrl, hint } of orderedEntries) {
    if (candidates.length >= maxItems) break;

    const existing = await findDuplicateBySourceUrl(postUrl);
    if (existing) continue;

    try {
      const { text, finalUrl } = await httpGetText(postUrl);
      if (!/\/post\/\d+/.test(finalUrl)) continue;

      const $ = cheerio.load(text);
      const title = $('title').text().replace(/\|\s*Emplois Burkina.*$/i, '').trim();
      $('script, style, nav, header, footer').remove();
      const bodyText = $('main').length
        ? $('main').text().replace(/\s+/g, ' ').trim()
        : $('body').text().replace(/\s+/g, ' ').trim();

      if (!bodyText || bodyText.length < 120) continue;

      const deadlineMatch = bodyText.match(/Date limite\s*:\s*([^\n|]{4,30})/i);
      if (deadlineMatch) {
        const parsedDeadline = parseFrenchDate(deadlineMatch[1]);
        if (isDateBeforeToday(parsedDeadline)) {
          skippedExpired++;
          continue;
        }
      }

      candidates.push({
        sourcePlatform: 'EMPLOISBURKINA_BF',
        sourceUrl: postUrl,
        label: title,
        rawText: `[Source: EmploisBurkina.bf | Catégorie suggérée: ${hint}]\nTitre: ${title}\nLien officiel: ${postUrl}\n\n${bodyText.slice(0, 5000)}`,
      });
    } catch (err: any) {
      console.warn(`[Collector:EMPLOISBURKINA_BF] Erreur détail ${postUrl}: ${err.message}`);
    }
  }

  return { candidates, skippedExpired };
}

/**
 * 2. EmploiBurkina.com — Couverture nationale (Bobo-Dioulasso & Ouagadougou) multi-filières
 */
async function collectEmploiBurkinaCom(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const listingUrls = [
    'https://www.emploiburkina.com/recherche-jobs-burkina-faso',
    'https://www.emploiburkina.com/recherche-jobs-burkina-faso?f%5B0%5D=im_field_offre_metiers%3A1115', // Juridique
    'https://www.emploiburkina.com/recherche-jobs-burkina-faso?f%5B0%5D=im_field_offre_metiers%3A31',   // IT
    'https://www.emploiburkina.com/recherche-jobs-burkina-faso?f%5B0%5D=im_field_offre_metiers%3A36',   // BTP
  ];

  const buckets: Array<Array<{ url: string; title: string; company: string; meta: string }>> = [];
  const seenUrls = new Set<string>();

  for (const listUrl of listingUrls) {
    const bucket: Array<{ url: string; title: string; company: string; meta: string }> = [];
    try {
      const { text } = await httpGetText(listUrl);
      const $ = cheerio.load(text);
      $('.card.card-job').each((_, el) => {
        const $card = $(el);
        let href = $card.attr('data-href') || $card.find('h3 a').attr('href') || '';
        if (href.startsWith('/')) href = `https://www.emploiburkina.com${href}`;
        const normUrl = normalizeSourceUrl(href);
        if (!normUrl || !normUrl.includes('/offre-emploi-burkina-faso/') || seenUrls.has(normUrl)) return;

        const title = $card.find('h3 a').text().trim();
        const company = $card.find('.card-job-company').text().trim();
        const meta = $card
          .find('ul li')
          .map((__, li) => $(li).text().replace(/\s+/g, ' ').trim())
          .get()
          .join(' | ');

        seenUrls.add(normUrl);
        bucket.push({ url: normUrl, title, company, meta });
      });
      if (bucket.length > 0) buckets.push(bucket);
    } catch (err: any) {
      console.warn(`[Collector:EMPLOIBURKINA] Erreur listing ${listUrl}: ${err.message}`);
    }
  }

  const ordered: Array<{ url: string; title: string; company: string; meta: string }> = [];
  let idx = 0;
  while (ordered.length < maxItems * 4) {
    let added = false;
    for (const bucket of buckets) {
      if (idx < bucket.length) {
        ordered.push(bucket[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx++;
  }

  const candidates: OpportunityCandidate[] = [];
  for (const summary of ordered) {
    if (candidates.length >= maxItems) break;

    const existing = await findDuplicateBySourceUrl(summary.url);
    if (existing) continue;

    try {
      const { text } = await httpGetText(summary.url);
      const $ = cheerio.load(text);
      $('.page-application-suggestion, script, style, nav, header, footer').remove();
      const detailText = $('.page-application-content').length
        ? $('.page-application-content').text().replace(/\s+/g, ' ').trim()
        : $('.job-description').first().text().replace(/\s+/g, ' ').trim();

      if (!detailText || detailText.length < 120) continue;

      if (
        /Région de\s*:\s*International/i.test(summary.meta) &&
        !/burkina|ouaga|bobo|remote|télétravail|depuis chez soi/i.test(detailText)
      ) {
        continue;
      }

      candidates.push({
        sourcePlatform: 'EMPLOIBURKINA',
        sourceUrl: summary.url,
        label: summary.title,
        rawText: `[Source: EmploiBurkina.com]\nTitre: ${summary.title}\nEntreprise: ${summary.company}\nMétadonnées: ${summary.meta}\nLien pour postuler: ${summary.url}\n\n${detailText.slice(0, 5000)}`,
      });
    } catch (err: any) {
      console.warn(`[Collector:EMPLOIBURKINA] Erreur détail ${summary.url}: ${err.message}`);
    }
  }

  return { candidates, skippedExpired: 0 };
}

/**
 * Utilitaire RSS générique (WordPress / SPIP)
 */
async function parseRssItems(feedUrl: string, limit: number = 15) {
  const { text } = await httpGetText(feedUrl);
  const $ = cheerio.load(text, { xmlMode: true });
  const items: Array<{ title: string; link: string; pubDate?: string; content: string }> = [];

  $('item')
    .slice(0, limit)
    .each((_, el) => {
      const $item = $(el);
      const title = $item.find('title').first().text().trim();
      const link = normalizeSourceUrl($item.find('link').first().text().trim()) || '';
      const pubDate = $item.find('pubDate').first().text().trim() || $item.find('dc\\:date').first().text().trim();
      const encoded = $item.find('content\\:encoded').first().text() || $item.find('description').first().text() || '';
      const cleanContent = cleanHtmlToText(encoded);
      if (title && link) {
        items.push({ title, link, pubDate, content: cleanContent });
      }
    });

  return items;
}

/**
 * 3. Opportunities For Africans (RSS) — Bourses, Stages & Fellowships ouverts aux Africains/Burkinabè
 */
async function collectOpportunitiesAfrica(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const feeds = [
    { url: 'https://www.opportunitiesforafricans.com/category/scholarships/feed/', hint: 'BOURSE' },
    { url: 'https://www.opportunitiesforafricans.com/category/internships/feed/', hint: 'STAGE' },
    { url: 'https://www.opportunitiesforafricans.com/category/fellowships/feed/', hint: 'BOURSE / FELLOWSHIP' },
  ];

  const feedBuckets: Array<Array<{ item: { title: string; link: string; pubDate?: string; content: string }; hint: string }>> = [];
  const seen = new Set<string>();

  for (const feed of feeds) {
    const bucket: Array<{ item: { title: string; link: string; pubDate?: string; content: string }; hint: string }> = [];
    try {
      const items = await parseRssItems(feed.url, 6);
      for (const item of items) {
        if (seen.has(item.link)) continue;
        seen.add(item.link);
        if (isCountryRestrictedOutsideBurkina(`${item.title} ${item.content}`)) continue;
        bucket.push({ item, hint: feed.hint });
      }
      if (bucket.length > 0) feedBuckets.push(bucket);
    } catch (err: any) {
      console.warn(`[Collector:OPPORTUNITIES_AFRICA] Erreur flux ${feed.url}: ${err.message}`);
    }
  }

  const candidates: OpportunityCandidate[] = [];
  let idx = 0;
  while (candidates.length < maxItems) {
    let added = false;
    for (const bucket of feedBuckets) {
      if (candidates.length >= maxItems) break;
      if (idx < bucket.length) {
        added = true;
        const { item, hint } = bucket[idx];
        const existing = await findDuplicateBySourceUrl(item.link);
        if (!existing) {
          candidates.push({
            sourcePlatform: 'OPPORTUNITIES_AFRICA',
            sourceUrl: item.link,
            label: item.title,
            rawText: `[Source: Opportunities For Africans | Type probable: ${hint}]\nTitle: ${item.title}\nApply / Source URL: ${item.link}\nPublished: ${item.pubDate || ''}\n\n${item.content.slice(0, 4800)}`,
          });
        }
      }
    }
    if (!added) break;
    idx++;
  }

  return { candidates, skippedExpired: 0 };
}

/**
 * 4. Scholarship Region (RSS) — Bourses internationales ouvertes aux étudiants internationaux/burkinabè
 */
async function collectScholarshipRegion(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const candidates: OpportunityCandidate[] = [];
  try {
    const items = await parseRssItems('https://www.scholarshipregion.com/feed/', 12);
    for (const item of items) {
      if (candidates.length >= maxItems) break;
      if (isCountryRestrictedOutsideBurkina(`${item.title} ${item.content}`)) continue;

      const existing = await findDuplicateBySourceUrl(item.link);
      if (existing) continue;

      candidates.push({
        sourcePlatform: 'SCHOLARSHIP_REGION',
        sourceUrl: item.link,
        label: item.title,
        rawText: `[Source: Scholarship Region | Type probable: BOURSE]\nTitle: ${item.title}\nSource URL: ${item.link}\nPublished: ${item.pubDate || ''}\n\n${item.content.slice(0, 4800)}`,
      });
    }
  } catch (err: any) {
    console.warn(`[Collector:SCHOLARSHIP_REGION] Erreur flux: ${err.message}`);
  }
  return { candidates, skippedExpired: 0 };
}

/**
 * 5. Remotive API — Emplois Télétravail (Worldwide / Africa / EMEA) accessibles depuis le Burkina Faso
 */
async function collectRemotive(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const candidates: OpportunityCandidate[] = [];
  try {
    const { text } = await httpGetText('https://remotive.com/api/remote-jobs?limit=35', 10000);
    const data = JSON.parse(text);
    const jobs: any[] = Array.isArray(data?.jobs) ? data.jobs : [];

    for (const job of jobs) {
      if (candidates.length >= maxItems) break;
      const loc = String(job.candidate_required_location || '');
      const titleStr = String(job.title || '');
      if (!/worldwide|anywhere|global|africa|emea/i.test(loc)) continue;
      if (/\b(german|dutch|spanish|portuguese|japanese|korean|polish|italian|mandarin)-speaking\b/i.test(titleStr)) continue;

      const jobUrl = normalizeSourceUrl(job.url);
      if (!jobUrl) continue;
      const existing = await findDuplicateBySourceUrl(jobUrl);
      if (existing) continue;

      const desc = cleanHtmlToText(String(job.description || ''));
      candidates.push({
        sourcePlatform: 'REMOTIVE',
        sourceUrl: jobUrl,
        label: job.title,
        rawText: `[Source: Remotive Remote Jobs API | Télétravail accessible depuis le Burkina Faso]\nTitre: ${job.title}\nEntreprise: ${job.company_name}\nCatégorie: ${job.category}\nLocalisation autorisée: ${loc}\nType: ${job.job_type || 'Remote'}\nSalaire: ${job.salary || 'Non précisé'}\nLien pour postuler: ${jobUrl}\n\n${desc.slice(0, 4500)}`,
      });
    }
  } catch (err: any) {
    console.warn(`[Collector:REMOTIVE] Erreur API: ${err.message}`);
  }
  return { candidates, skippedExpired: 0 };
}

/**
 * 6. Veille Burkina (LeFaso.net, 2iE, Burkina24, Sidwaya) — Concours, Bourses nationales, Appels à candidatures
 */
async function collectWordPressAndRssBurkina(
  sourcePlatform: 'LEFASO' | '2IE' | 'BURKINA24' | 'SIDWAYA',
  maxItems: number
): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const candidates: OpportunityCandidate[] = [];
  const seen = new Set<string>();

  try {
    if (sourcePlatform === 'LEFASO' || sourcePlatform === '2IE') {
      const feedUrls =
        sourcePlatform === 'LEFASO'
          ? ['https://lefaso.net/spip.php?page=backend', 'https://lefaso.net/spip.php?page=backend&id_rubrique=471']
          : ['https://www.2ie-edu.org/feed/'];

      for (const feedUrl of feedUrls) {
        if (candidates.length >= maxItems) break;
        const items = await parseRssItems(feedUrl, 25);
        for (const item of items) {
          if (candidates.length >= maxItems) break;
          if (seen.has(item.link)) continue;
          seen.add(item.link);
          if (!isLikelyActiveBurkinaOpportunity(item.title, item.content)) continue;

          const existing = await findDuplicateBySourceUrl(item.link);
          if (existing) continue;

          candidates.push({
            sourcePlatform,
            sourceUrl: item.link,
            label: item.title,
            rawText: `[Source: ${sourcePlatform}]\nTitre: ${item.title}\nLien: ${item.link}\nDate: ${item.pubDate || ''}\n\n${item.content.slice(0, 4800)}`,
          });
        }
      }
    } else {
      const baseUrl = sourcePlatform === 'BURKINA24' ? 'https://www.burkina24.com' : 'https://www.sidwaya.info';
      for (const kw of ['recrutement', 'bourse', 'concours']) {
        if (candidates.length >= maxItems) break;
        try {
          const { text } = await httpGetText(`${baseUrl}/wp-json/wp/v2/posts?per_page=8&search=${kw}`);
          const posts: any[] = JSON.parse(text);
          if (!Array.isArray(posts)) continue;

          for (const post of posts) {
            if (candidates.length >= maxItems) break;
            const link = normalizeSourceUrl(post.link);
            if (!link || seen.has(link)) continue;
            seen.add(link);

            const title = cleanHtmlToText(post.title?.rendered || '');
            const content = cleanHtmlToText(post.content?.rendered || post.excerpt?.rendered || '');
            if (!isLikelyActiveBurkinaOpportunity(title, content)) continue;

            const existing = await findDuplicateBySourceUrl(link);
            if (existing) continue;

            candidates.push({
              sourcePlatform,
              sourceUrl: link,
              label: title,
              rawText: `[Source: ${sourcePlatform}]\nTitre: ${title}\nLien: ${link}\nDate: ${post.date || ''}\n\n${content.slice(0, 4800)}`,
            });
          }
        } catch (kwErr: any) {
          console.warn(`[Collector:${sourcePlatform}] Erreur mot-clé "${kw}": ${kwErr.message}`);
        }
      }
    }
  } catch (err: any) {
    console.warn(`[Collector:${sourcePlatform}] Erreur globale: ${err.message}`);
  }

  return { candidates, skippedExpired: 0 };
}

/**
 * Utilitaire Apify : exécute un Actor en mode synchrone et retourne les items du dataset.
 */
async function runApifyActorSync(
  actorId: string,
  input: Record<string, any>,
  waitSecs: number = 90
): Promise<any[]> {
  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token) return [];

  const normalizedActor = actorId.includes('/') ? actorId.replace('/', '~') : actorId;
  const url = `https://api.apify.com/v2/acts/${encodeURIComponent(normalizedActor)}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=${waitSecs}&memory=512`;

  const response = await axios.post(url, input, {
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    timeout: (waitSecs + 15) * 1000,
  });

  return Array.isArray(response.data) ? response.data : [];
}

/**
 * 7A. Apify LinkedIn Jobs Scraper (valig/linkedin-jobs-scraper par défaut)
 */
async function collectApifyLinkedIn(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token) return { candidates: [], skippedExpired: 0 };

  const actorId = process.env.APIFY_LINKEDIN_ACTOR_ID?.trim() || 'valig/linkedin-jobs-scraper';
  const keywords =
    process.env.APIFY_LINKEDIN_KEYWORDS?.trim() ||
    'stage OR emploi OR comptable OR informatique OR droit OR marketing OR agronomie OR logistique';
  const location = process.env.APIFY_LINKEDIN_LOCATION?.trim() || 'Burkina Faso';
  const datePosted = process.env.APIFY_LINKEDIN_DATE_POSTED?.trim() || 'r604800';
  const limit = Math.min(Math.max(maxItems * 2, 6), 15);

  const candidates: OpportunityCandidate[] = [];
  try {
    const items = await runApifyActorSync(actorId, {
      keywords,
      location,
      datePosted,
      limit,
    });

    for (const item of items) {
      if (candidates.length >= maxItems) break;
      const url = normalizeSourceUrl(item.jobUrl || item.url || item.link || item.applyUrl);
      if (url) {
        const existing = await findDuplicateBySourceUrl(url);
        if (existing) continue;
      }

      const title = item.title || item.jobTitle || item.positionName || '';
      const company = item.companyName || item.company || '';
      const loc = item.location || location;
      const desc = item.descriptionText || item.description || item.jobDescription || '';
      const postedAt = item.postedAt || item.publishedAt || item.date || '';

      if (!title && !desc) continue;

      candidates.push({
        sourcePlatform: 'LINKEDIN',
        sourceUrl: url,
        label: title || 'Offre LinkedIn',
        rawText: `[Source: LinkedIn via Apify]\nTitre: ${title}\nEntreprise: ${company}\nLocalisation: ${loc}\nDate publication: ${postedAt}\nLien pour postuler: ${url || item.applyUrl || ''}\n\n${String(desc).slice(0, 4800)}`,
      });
    }
  } catch (err: any) {
    console.warn(`[Collector:APIFY_LINKEDIN] Erreur Actor ${actorId}: ${err.message}`);
  }

  return { candidates, skippedExpired: 0 };
}

/**
 * 7B. Apify Facebook Posts (Pages ciblées et/ou Recherche par mots-clés Burkina)
 */
async function collectApifyFacebook(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token) return { candidates: [], skippedExpired: 0 };

  const pageUrls = (process.env.APIFY_FACEBOOK_PAGE_URLS || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  const searchQueries = (
    process.env.APIFY_FACEBOOK_SEARCH_QUERIES ||
    'recrutement Burkina Faso,offre de stage Ouagadougou,recrutement Bobo-Dioulasso'
  )
    .split(',')
    .map((q) => q.trim())
    .filter(Boolean);

  const rawPosts: any[] = [];

  if (pageUrls.length > 0) {
    const pageActorId = process.env.APIFY_FACEBOOK_PAGE_ACTOR_ID?.trim() || 'apify/facebook-posts-scraper';
    try {
      const items = await runApifyActorSync(pageActorId, {
        startUrls: pageUrls.map((url) => ({ url })),
        resultsLimit: Math.min(Math.max(maxItems * 2, 5), 10),
        onlyPostsNewerThan: '3 days',
        captionText: false,
      });
      rawPosts.push(...items);
    } catch (err: any) {
      console.warn(`[Collector:APIFY_FACEBOOK] Erreur Pages Actor ${pageActorId}: ${err.message}`);
    }
  }

  if (rawPosts.length < maxItems * 2 && searchQueries.length > 0) {
    const searchActorId = process.env.APIFY_FACEBOOK_SEARCH_ACTOR_ID?.trim() || 'scraper_one/facebook-posts-search';
    for (const query of searchQueries.slice(0, 3)) {
      if (rawPosts.length >= maxItems * 3) break;
      try {
        const items = await runApifyActorSync(searchActorId, {
          query,
          resultsCount: 6,
          searchType: 'latest',
        });
        rawPosts.push(...items);
      } catch (err: any) {
        console.warn(`[Collector:APIFY_FACEBOOK] Erreur Search Actor (${query}): ${err.message}`);
      }
    }
  }

  const candidates: OpportunityCandidate[] = [];
  const seenUrls = new Set<string>();
  const opportunityCueRegex =
    /\b(recrute|recrutement|stage|stagiaire|emploi|offre|appel [àa] candidatures?|bourse|concours|postuler|candidature|dossier|cv)\b/i;

  for (const post of rawPosts) {
    if (candidates.length >= maxItems) break;

    const postUrl = normalizeSourceUrl(post.url || post.postUrl || post.link);
    if (postUrl) {
      if (seenUrls.has(postUrl)) continue;
      seenUrls.add(postUrl);
      const existing = await findDuplicateBySourceUrl(postUrl);
      if (existing) continue;
    }

    const ocrTexts = [
      ...(Array.isArray(post.media) ? post.media.map((m: any) => m?.ocrText) : []),
      ...(Array.isArray(post.attachments) ? post.attachments.map((a: any) => a?.ocrText || a?.title || a?.description) : []),
    ]
      .filter(Boolean)
      .join('\n');

    const pageName =
      typeof post.pageName === 'string'
        ? post.pageName
        : post.pageName?.name || post.author?.name || post.user?.name || post.authorName || '';

    const postDate =
      post.time ||
      post.publishedAt ||
      (typeof post.timestamp === 'number' ? new Date(post.timestamp).toISOString().split('T')[0] : '');

    const combinedText = [
      post.postText || post.text || post.message || post.content || '',
      post.sharedPost?.postText || post.sharedPost?.text || '',
      post.previewTitle || '',
      post.previewDescription || '',
      ocrTexts,
    ]
      .filter(Boolean)
      .join('\n');

    if (combinedText.length < 40 || !opportunityCueRegex.test(combinedText)) continue;

    candidates.push({
      sourcePlatform: 'FACEBOOK',
      sourceUrl: postUrl,
      label: (post.previewTitle || combinedText.split('\n')[0] || 'Offre Facebook').slice(0, 100),
      rawText: `[Source: Facebook via Apify]\nPage/Auteur: ${pageName}\nDate: ${postDate}\nLien publication: ${postUrl || ''}\nLien externe: ${post.link || ''}\n\n${combinedText.slice(0, 4800)}`,
    });
  }

  return { candidates, skippedExpired: 0 };
}

/**
 * 7C. Connecteur optionnel Apify Datasets pré-existants si APIFY_OPPORTUNITY_DATASET_IDS configuré
 */
async function collectApifyDatasets(maxItems: number): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  const token = process.env.APIFY_API_TOKEN;
  const datasetsRaw = process.env.APIFY_OPPORTUNITY_DATASET_IDS;
  if (!token || !datasetsRaw) {
    return { candidates: [], skippedExpired: 0 };
  }

  const datasetIds = datasetsRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const candidates: OpportunityCandidate[] = [];
  for (const datasetId of datasetIds) {
    if (candidates.length >= maxItems) break;
    try {
      const { text } = await httpGetText(
        `https://api.apify.com/v2/datasets/${encodeURIComponent(datasetId)}/items?token=${encodeURIComponent(token)}&limit=20`
      );
      const items: any[] = JSON.parse(text);
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        if (candidates.length >= maxItems) break;
        const url = normalizeSourceUrl(item.url || item.jobUrl || item.postUrl || item.link);
        if (url) {
          const existing = await findDuplicateBySourceUrl(url);
          if (existing) continue;
        }
        const rawText = [
          item.title || item.positionName || '',
          item.company || item.companyName || item.pageName || '',
          item.location || '',
          item.text || item.description || JSON.stringify(item).slice(0, 3000),
          url ? `Lien: ${url}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        if (rawText.length < 40) continue;
        candidates.push({
          sourcePlatform: 'APIFY',
          sourceUrl: url,
          label: item.title || item.positionName || 'Apify Item',
          rawText: rawText.slice(0, 5000),
        });
      }
    } catch (err: any) {
      console.warn(`[Collector:APIFY] Erreur dataset ${datasetId}: ${err.message}`);
    }
  }

  return { candidates, skippedExpired: 0 };
}

export function getAvailableOpportunitySources(): Array<{
  id: OpportunitySourceId;
  name: string;
  coverage: string;
  configured: boolean;
}> {
  const hasApifyToken = Boolean(process.env.APIFY_API_TOKEN?.trim());
  return [
    { id: 'EMPLOISBURKINA_BF', name: 'EmploisBurkina.bf', coverage: 'Emplois, Stages, Concours & Bourses BF (Ouaga, Bobo, provinces)', configured: true },
    { id: 'EMPLOIBURKINA', name: 'EmploiBurkina.com', coverage: 'Emplois & Stages BF multi-filières (Droit, Finance, IT, Agro, BTP, RH)', configured: true },
    { id: 'OPPORTUNITIES_AFRICA', name: 'Opportunities For Africans (RSS)', coverage: 'Bourses, Stages & Fellowships internationaux ouverts BF', configured: true },
    { id: 'SCHOLARSHIP_REGION', name: 'Scholarship Region (RSS)', coverage: 'Bourses d\'études internationales (Master, PhD, Licence)', configured: true },
    { id: 'REMOTIVE', name: 'Remotive (API)', coverage: 'Télétravail / Remote accessible depuis le Burkina Faso', configured: true },
    { id: 'LEFASO', name: 'LeFaso.net (RSS)', coverage: 'Veille communiqués, concours et recrutements Burkina', configured: true },
    { id: '2IE', name: 'Institut 2iE (RSS)', coverage: 'Bourses et appels à candidatures 2iE Ouagadougou', configured: true },
    { id: 'BURKINA24', name: 'Burkina24 (API WP)', coverage: 'Veille concours, bourses et recrutements nationaux', configured: true },
    { id: 'SIDWAYA', name: 'Sidwaya (API WP)', coverage: 'Veille concours publics et bourses MESRI/État', configured: true },
    {
      id: 'APIFY_LINKEDIN',
      name: 'LinkedIn Jobs (Apify)',
      coverage: 'Emplois & Stages LinkedIn Burkina Faso (actif dès que APIFY_API_TOKEN est défini)',
      configured: hasApifyToken,
    },
    {
      id: 'APIFY_FACEBOOK',
      name: 'Facebook Pages & Search (Apify)',
      coverage: 'Pages et annonces Facebook Burkina Faso (actif dès que APIFY_API_TOKEN est défini)',
      configured: hasApifyToken,
    },
    {
      id: 'APIFY',
      name: 'Apify Datasets (Optionnel)',
      coverage: 'Datasets Apify personnalisés via APIFY_OPPORTUNITY_DATASET_IDS',
      configured: Boolean(hasApifyToken && process.env.APIFY_OPPORTUNITY_DATASET_IDS?.trim()),
    },
  ];
}

async function collectForSource(
  source: OpportunitySourceId,
  maxPerSource: number
): Promise<{ candidates: OpportunityCandidate[]; skippedExpired: number }> {
  switch (source) {
    case 'EMPLOISBURKINA_BF':
      return collectEmploisBurkinaBf(maxPerSource);
    case 'EMPLOIBURKINA':
      return collectEmploiBurkinaCom(maxPerSource);
    case 'OPPORTUNITIES_AFRICA':
      return collectOpportunitiesAfrica(maxPerSource);
    case 'SCHOLARSHIP_REGION':
      return collectScholarshipRegion(maxPerSource);
    case 'REMOTIVE':
      return collectRemotive(maxPerSource);
    case 'LEFASO':
    case '2IE':
    case 'BURKINA24':
    case 'SIDWAYA':
      return collectWordPressAndRssBurkina(source, maxPerSource);
    case 'APIFY_LINKEDIN':
      return collectApifyLinkedIn(maxPerSource);
    case 'APIFY_FACEBOOK':
      return collectApifyFacebook(maxPerSource);
    case 'APIFY':
      return collectApifyDatasets(maxPerSource);
    default:
      return { candidates: [], skippedExpired: 0 };
  }
}

export function getLastOpportunitySyncStatus() {
  return {
    syncInProgress,
    lastSyncReport,
    sources: getAvailableOpportunitySources(),
  };
}

/**
 * Exécute une collecte complète multi-sources avec archivage des offres expirées,
 * classification Gemini et contrôle anti-doublon.
 */
export async function syncAllOpportunities(options: {
  sources?: OpportunitySourceId[];
  maxPerSource?: number;
  archiveExpired?: boolean;
} = {}): Promise<OpportunitySyncReport> {
  if (syncInProgress) {
    throw new Error('Une synchronisation des opportunités est déjà en cours');
  }

  syncInProgress = true;
  const startedAt = new Date();
  const maxPerSource = Math.min(Math.max(options.maxPerSource || 5, 1), 15);
  const hasApifyToken = Boolean(process.env.APIFY_API_TOKEN?.trim());
  const selectedSources: OpportunitySourceId[] =
    options.sources && options.sources.length > 0
      ? options.sources
      : [
          'EMPLOISBURKINA_BF',
          'EMPLOIBURKINA',
          'OPPORTUNITIES_AFRICA',
          'SCHOLARSHIP_REGION',
          'REMOTIVE',
          'LEFASO',
          '2IE',
          'BURKINA24',
          'SIDWAYA',
          ...(hasApifyToken ? (['APIFY_LINKEDIN', 'APIFY_FACEBOOK'] as OpportunitySourceId[]) : []),
          ...(hasApifyToken && process.env.APIFY_OPPORTUNITY_DATASET_IDS?.trim()
            ? (['APIFY'] as OpportunitySourceId[])
            : []),
        ];

  console.log(`\n🚀 [Opportunity Sync] Démarrage collecte multi-sources (${selectedSources.join(', ')})...`);

  try {
    const archivedExpired = options.archiveExpired === false ? 0 : await archiveExpiredOpportunities();
    const sourceReports: SourceSyncReport[] = [];

    for (const source of selectedSources) {
      const report: SourceSyncReport = {
        source,
        discovered: 0,
        attempted: 0,
        created: 0,
        skippedDuplicate: 0,
        skippedExpired: 0,
        rejectedByAI: 0,
        errors: 0,
        errorMessages: [],
      };

      try {
        const { candidates, skippedExpired } = await collectForSource(source, maxPerSource);
        report.discovered = candidates.length + skippedExpired;
        report.skippedExpired = skippedExpired;

        for (const candidate of candidates) {
          report.attempted++;
          try {
            const res = await ingestRawOpportunity(
              candidate.rawText,
              candidate.sourcePlatform,
              candidate.sourceUrl
            );
            if (res.success) {
              report.created++;
              console.log(
                `[Opportunity Sync] ✅ [${source}] +1 ${res.opportunity.type} "${res.opportunity.title}" (${res.opportunity.filiere} | ${res.opportunity.city})`
              );
            } else if (res.isDuplicate) {
              report.skippedDuplicate++;
            } else {
              report.rejectedByAI++;
            }
          } catch (itemErr: any) {
            report.errors++;
            report.errorMessages.push(itemErr.message);
          }

          await sleep(600);
        }
      } catch (sourceErr: any) {
        report.errors++;
        report.errorMessages.push(sourceErr.message);
      }

      sourceReports.push(report);
    }

    const finishedAt = new Date();
    const summary: OpportunitySyncReport = {
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      archivedExpired,
      totalCreated: sourceReports.reduce((acc, s) => acc + s.created, 0),
      totalDuplicates: sourceReports.reduce((acc, s) => acc + s.skippedDuplicate, 0),
      totalRejected: sourceReports.reduce((acc, s) => acc + s.rejectedByAI, 0),
      totalErrors: sourceReports.reduce((acc, s) => acc + s.errors, 0),
      sources: sourceReports,
    };

    lastSyncReport = summary;
    console.log(
      `✅ [Opportunity Sync] Terminé en ${(summary.durationMs / 1000).toFixed(1)}s — Créées: ${summary.totalCreated}, Doublons: ${summary.totalDuplicates}, Rejetées: ${summary.totalRejected}, Archivées: ${summary.archivedExpired}`
    );

    return summary;
  } finally {
    syncInProgress = false;
  }
}

/**
 * Démarre la synchronisation périodique automatique au boot du backend.
 */
export function startOpportunityAutoSync() {
  const enabled = process.env.OPPORTUNITY_AUTO_SYNC !== 'false';
  if (!enabled) {
    console.log('ℹ️ [Opportunity AutoSync] Désactivé via OPPORTUNITY_AUTO_SYNC=false');
    return;
  }

  if (autoSyncIntervalHandle) {
    clearInterval(autoSyncIntervalHandle);
  }

  const intervalHours = Math.max(1, parseInt(process.env.OPPORTUNITY_SYNC_INTERVAL_HOURS || '24', 10) || 24);
  const intervalMs = intervalHours * 60 * 60 * 1000;

  // Première synchronisation différée 45s après le démarrage du serveur
  setTimeout(() => {
    syncAllOpportunities({ maxPerSource: 4 }).catch((err) => {
      console.error('[Opportunity AutoSync] Erreur sync initiale:', err.message);
    });
  }, 45000);

  autoSyncIntervalHandle = setInterval(() => {
    syncAllOpportunities({ maxPerSource: 5 }).catch((err) => {
      console.error('[Opportunity AutoSync] Erreur sync périodique:', err.message);
    });
  }, intervalMs);

  console.log(`✅ [Opportunity AutoSync] Activé (toutes les ${intervalHours}h)`);
}
