import OpenAI from 'openai';
import prisma from '../config/prisma';
import { OpportunityType, EntityStatus } from '@prisma/client';

// ─── Gemini Client Configuration ───────────────────────────
const API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.OPENROUTER_API_KEY;
const isGemini = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
const BASE_URL =
  process.env.GEMINI_BASE_URL ||
  (isGemini
    ? 'https://generativelanguage.googleapis.com/v1beta/openai'
    : process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1');
const OPPORTUNITY_MODEL = process.env.GEMINI_OPPORTUNITY_MODEL || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';

const gemini = new OpenAI({
  apiKey: API_KEY,
  baseURL: BASE_URL,
});

async function callOpportunityLLM(messages: any[], maxTokens: number = 3000) {
  const model = OPPORTUNITY_MODEL;
  try {
    return await gemini.chat.completions.create({
      model,
      messages,
      temperature: 0.1,
      max_tokens: maxTokens,
    });
  } catch (err: any) {
    const isRateLimit = err.status === 429 || /rate.?limit|429/i.test(err.message || '');
    const isOverload = err.status === 503 || /demand|503/i.test(err.message || '');
    if (isRateLimit || (model !== 'gemini-3.5-flash' && isOverload)) {
      const waitMs = isRateLimit ? 2500 : 800;
      console.warn(`[Opportunity LLM] ⚠️ ${model} indisponible (${err.status || 'err'}). Attente ${waitMs}ms & repli sur gemini-3.5-flash...`);
      await new Promise((r) => setTimeout(r, waitMs));
      return await gemini.chat.completions.create({
        model: isRateLimit ? model : 'gemini-3.5-flash',
        messages,
        temperature: 0.1,
        max_tokens: maxTokens,
      });
    }
    throw err;
  }
}

// ─── Taxonomie Officielle Université Aube Nouvelle (UAUBEN) ─
export const UAUBEN_TAXONOMY: Record<string, string[]> = {
  'High Tech (ISIG International)': [
    'Génie informatique',
    'Électricité industrielle',
    'Électronique',
    'Réseaux et Télécommunication',
    'Systèmes et réseaux',
    'Management des systèmes d\'information',
  ],
  'Sciences Juridiques et Politiques (UFR/SJP)': [
    'Droit privé',
    'Droit public',
    'Sciences juridiques',
  ],
  'Sciences Économiques et de Gestion (UFR/SEG)': [
    'Analyse économique',
    'Management international',
    'Assurance Banque',
    'Techniques comptables et financières',
    'Marketing',
    'Transport et Logistique',
    'Gestion des Ressources Humaines',
    'Gestion des Projets',
    'Finances Banque',
  ],
  'Sciences et Technologies (UFR/ST)': [
    'Agronomie',
    'Bâtiments et Travaux Publics (BTP)',
    'Architecture',
    'Urbanisme',
    'Bio-Analyse et Assurance Qualité',
    'Environnement',
    'Nutrition Humaine et Diététique',
    'Industries Agroalimentaires',
  ],
  'Communication, Journalisme et Arts (IMCJAC)': [
    'Psychologie',
    'Sociologie',
    'Communication pour le développement',
    'Communication des organisations',
    'Journalisme',
    'Lettres Modernes',
    'Études Anglophones',
    'Assistanat de direction bilingue',
    'Diplomatie',
    'Management de l\'humanitaire',
  ],
};

// Liste plate de toutes les filières pour le matching
export const ALL_FILIERES: string[] = Object.values(UAUBEN_TAXONOMY).flat();

const FILIERE_KEYWORD_RULES: Array<{ filiere: string; keywords: RegExp }> = [
  { filiere: 'Agronomie', keywords: /\b(agronom|agricole|agriculture|elevage|élevage|avicult|semence|agrobusiness|rural|zootechn)\b/i },
  { filiere: 'Industries Agroalimentaires', keywords: /\b(agroalimentaire|agro-alimentaire|pâtissier|patissier|transformation alimentaire|denrées)\b/i },
  { filiere: 'Nutrition Humaine et Diététique', keywords: /\b(nutrition|diététique|dietetique|malnutrition|santé publique)\b/i },
  { filiere: 'Bio-Analyse et Assurance Qualité', keywords: /\b(laboratoire|bio-analyse|biologie|qualité|qhse|hse|hygiène|chimie|santé)\b/i },
  { filiere: 'Environnement', keywords: /\b(environnement|climat|écolog|ecolog|forêt|eau|hydraulique|assainissement|développement durable)\b/i },
  { filiere: 'Bâtiments et Travaux Publics (BTP)', keywords: /\b(btp|génie civil|genie civil|bâtiment|travaux publics|chantier|génie minier|mine|minier|topograph)\b/i },
  { filiere: 'Architecture', keywords: /\b(architecte|architecture)\b/i },
  { filiere: 'Urbanisme', keywords: /\b(urbanisme|aménagement urbain|foncier)\b/i },
  { filiere: 'Électricité industrielle', keywords: /\b(électricit|electricit|solaire|énergie|energie|froid|climatisation|électromécan|maintenance industrielle)\b/i },
  { filiere: 'Électronique', keywords: /\b(électronique|electronique|embarqué|iot|automatisme)\b/i },
  { filiere: 'Réseaux et Télécommunication', keywords: /\b(télécom|telecom|fibre optique|réseau|reseau|cissp|ccna)\b/i },
  { filiere: 'Systèmes et réseaux', keywords: /\b(administrateur système|sysadmin|devops|cloud|cybersécurité|cybersecurite|rssi|it support|service desk)\b/i },
  { filiere: 'Management des systèmes d\'information', keywords: /\b(système d'information|systèmes d'information|dsi|erp|si|data analyst|data engineer|business intelligence)\b/i },
  { filiere: 'Génie informatique', keywords: /\b(informatique|développeur|developpeur|software|full-stack|fullstack|frontend|backend|react|flutter|python|web|mobile|wordpress|programmeur)\b/i },
  { filiere: 'Droit privé', keywords: /\b(droit privé|droit des affaires|juriste d'entreprise|contrats|conformité|compliance|notariat)\b/i },
  { filiere: 'Droit public', keywords: /\b(droit public|fonction publique|administration publique|marchés publics|passation des marchés)\b/i },
  { filiere: 'Sciences juridiques', keywords: /\b(juridique|droit|juriste|contentieux|légal|legal)\b/i },
  { filiere: 'Techniques comptables et financières', keywords: /\b(comptable|comptabilité|comptabilite|audit|contrôle de gestion|controle de gestion|syscohada|fiscal|trésorerie)\b/i },
  { filiere: 'Finances Banque', keywords: /\b(finance|financier|daf|banque|microfinance|crédit|investissement|portefeuille)\b/i },
  { filiere: 'Assurance Banque', keywords: /\b(assurance|actuariat|sinistre)\b/i },
  { filiere: 'Transport et Logistique', keywords: /\b(logistique|logisticien|supply chain|transport|transit|douane|stock|magasinier|approvisionnement|achat)\b/i },
  { filiere: 'Gestion des Ressources Humaines', keywords: /\b(ressources humaines|rh|recrutement|paie|talents|people ops)\b/i },
  { filiere: 'Gestion des Projets', keywords: /\b(gestion de projet|gestion des projets|chef de projet|suivi-évaluation|suivi evaluation|coordinateur de projet|pmo)\b/i },
  { filiere: 'Marketing', keywords: /\b(marketing|commercial|vente|sales|business development|digital|community manager|e-commerce|crm)\b/i },
  { filiere: 'Management international', keywords: /\b(management|directeur général|direction|entrepreneuriat|startup|commerce international)\b/i },
  { filiere: 'Analyse économique', keywords: /\b(économiste|economiste|économie|statistique|macroéconom)\b/i },
  { filiere: 'Management de l\'humanitaire', keywords: /\b(humanitaire|ong|plaidoyer|bénévole|benevole|volontaire|protection|développement communautaire|oxfam|unicef|pnud)\b/i },
  { filiere: 'Communication des organisations', keywords: /\b(communication|relations publiques|chargé de com|évènementiel)\b/i },
  { filiere: 'Communication pour le développement', keywords: /\b(communication pour le développement|sensibilisation|animateur terrain|mobilisation sociale)\b/i },
  { filiere: 'Journalisme', keywords: /\b(journalis|média|media|presse|rédacteur|éditorial|writer)\b/i },
  { filiere: 'Assistanat de direction bilingue', keywords: /\b(assistant|assistanat|secrétaire|secretaire|office assistant|réception|accueil|support client)\b/i },
  { filiere: 'Études Anglophones', keywords: /\b(anglais|bilingue|traduct|interprète)\b/i },
  { filiere: 'Diplomatie', keywords: /\b(diplomatie|relations internationales|coopération|ambassade|droits humains)\b/i },
  { filiere: 'Sociologie', keywords: /\b(sociologie|social|enquêteur|enquête terrain)\b/i },
  { filiere: 'Psychologie', keywords: /\b(psychologie|psychologue|accompagnement psychosocial)\b/i },
];

// Mots-clés d'arnaques typiques en Afrique de l'Ouest / Burkina Faso
const SCAM_TRIGGER_PATTERNS = [
  /orange\s*money/i,
  /moov\s*money/i,
  /wave\s*money/i,
  /frais\s*de\s*(dossier|traitement|badge|tenue|uniforme|s[ée]lection|timbre)/i,
  /payer\s*pour\s*(postuler|l['e]\s*entretien|le\s*test)/i,
  /envoi(er)?\s*(de\s*l['']argent|\d+\s*(fcfa|cfa|f))/i,
  /caution\s*remboursable/i,
  /d[ée]p[ôo]t\s*de\s*garantie/i,
  /western\s*union/i,
  /moneygram/i,
];

const STOP_WORDS = new Set([
  'de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'ou', 'en', 'au', 'aux',
  'pour', 'avec', 'dans', 'sur', 'par', 'chez', 'son', 'ses', 'recrute', 'recrutement',
  'offre', 'offres', 'poste', 'postes', 'avis', 'h', 'f', 'hf', 'the', 'for', 'and', 'of', 'in',
  'a', 'an', 'to', 'burkina', 'faso', 'ouagadougou', 'bobo', 'dioulasso',
  'je', 'tu', 'il', 'elle', 'nous', 'vous', 'ils', 'elles', 'suis', 'es', 'est', 'sont', 'etes',
  'etre', 'avoir', 'avez', 'ont', 'cherche', 'cherchons', 'recherche', 'disponible', 'disponibles',
  'quel', 'quels', 'quelle', 'quelles', 'existe', 'trouver', 'trouve', 'voir', 'donne', 'donner',
  'propose', 'proposer', 'besoin', 'faire', 'peux', 'pouvez', 'bonjour', 'salut', 'merci', 'svp',
  'stage', 'stages', 'emploi', 'emplois', 'travail', 'boulot', 'opportunite', 'opportunites',
  'bourse', 'bourses', 'concours', 'filiere', 'plus', 'sans', 'tout', 'tous', 'toutes',
]);

const GENERIC_COMPANIES = new Set([
  'entreprise partenaire',
  'non precise',
  'non specifie',
  'anonyme',
  'confidentiel',
  'autre',
  'inconnu',
]);

/**
 * Normalise une URL source en supprimant les paramètres de tracking et slash final.
 */
export function normalizeSourceUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  try {
    const parsed = new URL(trimmed);
    const trackingParams = [
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
      'fbclid', 'gclid', 'ref', 'mc_cid', 'mc_eid',
    ];
    for (const p of trackingParams) {
      parsed.searchParams.delete(p);
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function normalizeComparisonText(value?: string | null): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const ABBREV_MAP: Record<string, string> = {
  dev: 'developpement',
  info: 'informatique',
  compta: 'comptabilite',
  rh: 'ressources',
  com: 'communication',
  telecom: 'telecommunication',
  telecoms: 'telecommunication',
  btp: 'batiment',
  ong: 'humanitaire',
};

function tokenizeSignificantWords(value: string): Set<string> {
  const normalized = normalizeComparisonText(value);
  const tokens = normalized
    .split(/\s+/)
    .map((t) => ABBREV_MAP[t] || t)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  return new Set(tokens);
}

function computeOverlapStats(a: Set<string>, b: Set<string>): { jaccard: number; overlap: number; intersection: number } {
  if (a.size === 0 || b.size === 0) return { jaccard: 0, overlap: 0, intersection: 0 };
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection++;
  }
  const union = a.size + b.size - intersection;
  const minSize = Math.min(a.size, b.size);
  return {
    jaccard: union === 0 ? 0 : intersection / union,
    overlap: minSize === 0 ? 0 : intersection / minSize,
    intersection,
  };
}

function safeTruncate(value: string | undefined | null, maxLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength - 1).trimEnd() + '…' : trimmed;
}

function getStartOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function isDeadlineInPast(deadline?: Date | string | null): boolean {
  if (!deadline) return false;
  const parsed = deadline instanceof Date ? deadline : new Date(deadline);
  if (isNaN(parsed.getTime())) return false;
  const endOfDeadlineDay = new Date(parsed);
  endOfDeadlineDay.setHours(23, 59, 59, 999);
  return endOfDeadlineDay < getStartOfToday();
}

function inferFiliere(candidate: string, contextText: string): string {
  if (ALL_FILIERES.includes(candidate)) {
    return candidate;
  }

  const lowerCandidate = candidate.toLowerCase();
  const exactSubstring = ALL_FILIERES.find(
    (f) => lowerCandidate.includes(f.toLowerCase()) || f.toLowerCase().includes(lowerCandidate)
  );
  if (exactSubstring) {
    return exactSubstring;
  }

  const combined = `${candidate} ${contextText}`;
  for (const rule of FILIERE_KEYWORD_RULES) {
    if (rule.keywords.test(combined)) {
      return rule.filiere;
    }
  }

  return 'Management de l\'humanitaire';
}

function findDepartementForFiliere(filiere: string): string {
  for (const [dep, filieres] of Object.entries(UAUBEN_TAXONOMY)) {
    if (filieres.includes(filiere)) {
      return dep;
    }
  }
  return 'Sciences Économiques et de Gestion (UFR/SEG)';
}

/**
 * Vérification heuristique rapide anti-arnaque
 */
export function quickScamCheck(text: string): { isScam: boolean; reason?: string } {
  for (const pattern of SCAM_TRIGGER_PATTERNS) {
    if (pattern.test(text)) {
      return {
        isScam: true,
        reason: `Détection de terme suspect d'arnaque financière : ${pattern.source}`,
      };
    }
  }
  return { isScam: false };
}

export interface ClassifiedOpportunity {
  isLegitimate: boolean;
  rejectionReason?: string;
  isBurkinaFaso: boolean;
  title: string;
  company: string;
  departement: string;
  filiere: string;
  niveau?: string;
  city: string;
  type: OpportunityType;
  description: string;
  requirements?: string;
  howToApply: string;
  deadline?: string;
  expiresAt: string;
}

/**
 * Vérifie si une URL source existe déjà en base (avant appel LLM).
 */
export async function findDuplicateBySourceUrl(sourceUrl?: string | null) {
  const normalized = normalizeSourceUrl(sourceUrl);
  if (!normalized) return null;

  const candidates = Array.from(
    new Set([normalized, `${normalized}/`, sourceUrl!.trim()].filter(Boolean))
  );

  return prisma.opportunity.findFirst({
    where: {
      sourceUrl: { in: candidates },
    },
    select: { id: true, title: true, company: true, sourceUrl: true, status: true },
  });
}

/**
 * Vérifie si une opportunité similaire existe déjà en base (titre + entreprise / tokens).
 */
export async function findDuplicateByContent(params: {
  title: string;
  company: string;
  city?: string;
  type?: OpportunityType;
}) {
  const recentWindow = new Date(Date.now() - 45 * 24 * 3600 * 1000);
  const existingRows = await prisma.opportunity.findMany({
    where: {
      OR: [
        { status: EntityStatus.ACTIVE },
        { createdAt: { gte: recentWindow } },
      ],
    },
    select: {
      id: true,
      title: true,
      company: true,
      city: true,
      type: true,
      status: true,
    },
  });

  const targetTitle = normalizeComparisonText(params.title);
  const targetCompany = normalizeComparisonText(params.company);
  const targetCity = normalizeComparisonText(params.city);
  const targetTokens = tokenizeSignificantWords(params.title);
  const targetCompanyTokens = tokenizeSignificantWords(params.company);
  const isTargetCompanyGeneric = !targetCompany || GENERIC_COMPANIES.has(targetCompany);

  for (const row of existingRows) {
    const rowTitle = normalizeComparisonText(row.title);
    const rowCompany = normalizeComparisonText(row.company);
    const rowCity = normalizeComparisonText(row.city);
    const isRowCompanyGeneric = !rowCompany || GENERIC_COMPANIES.has(rowCompany);

    const sameCompany =
      !isTargetCompanyGeneric &&
      !isRowCompanyGeneric &&
      (rowCompany === targetCompany ||
        rowCompany.includes(targetCompany) ||
        targetCompany.includes(rowCompany) ||
        computeOverlapStats(targetCompanyTokens, tokenizeSignificantWords(row.company)).jaccard >= 0.5);

    if (rowTitle === targetTitle && (sameCompany || isTargetCompanyGeneric || isRowCompanyGeneric)) {
      return row;
    }

    const titleStats = computeOverlapStats(targetTokens, tokenizeSignificantWords(row.title));
    if (sameCompany && (titleStats.jaccard >= 0.58 || (titleStats.overlap >= 0.72 && titleStats.intersection >= 2))) {
      return row;
    }

    if (titleStats.jaccard >= 0.88 && (!targetCity || !rowCity || targetCity === rowCity)) {
      return row;
    }
  }

  return null;
}

/**
 * Analyse et extrait une opportunité brute via Gemini en respectant
 * strictement les filières UAUBEN, les dates limites actives et les filtres anti-arnaque.
 */
export async function classifyOpportunityWithAI(rawText: string): Promise<ClassifiedOpportunity> {
  // 1. Pré-filtre rapide anti-arnaque
  const quickCheck = quickScamCheck(rawText);
  if (quickCheck.isScam) {
    return {
      isLegitimate: false,
      rejectionReason: quickCheck.reason || 'Demande suspecte de paiement financier',
      isBurkinaFaso: false,
      title: '',
      company: '',
      departement: '',
      filiere: '',
      city: 'Ouagadougou',
      type: OpportunityType.STAGE,
      description: '',
      howToApply: '',
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    };
  }

  const todayIso = new Date().toISOString().split('T')[0];

  // 2. Définition de la taxonomie pour le prompt
  const taxonomyDescription = Object.entries(UAUBEN_TAXONOMY)
    .map(([dep, filieres]) => `- ${dep} :\n  ${filieres.join(', ')}`)
    .join('\n');

  const systemPrompt = `Tu es l'analyste en chef des opportunités de stages, emplois, concours et bourses pour l'Université Aube Nouvelle (UAUBEN) au Burkina Faso (campus de Bobo-Dioulasso et Ouagadougou).
DATE DU JOUR : ${todayIso}

Ton rôle est de lire une annonce brute et de l'extraire en JSON structuré et vérifié.

RÈGLES DE SÉCURITÉ ET DE PERTINENCE ABSOLUES :
1. VALIDITÉ TEMPORELLE :
   - Si l'annonce indique une date limite de candidature STRICTEMENT ANTÉRIEURE à aujourd'hui (${todayIso}), marque "isLegitimate": false et "rejectionReason": "Date limite de candidature déjà dépassée".
   - Si l'annonce est un simple article de presse généraliste, une mise en garde ou un résultat passé sans appel à candidatures actif, marque "isLegitimate": false.

2. LOCALISATION ET ACCESSIBILITÉ BURKINA FASO ("isBurkinaFaso") :
   - ACCEPTER ("isBurkinaFaso": true) :
     a) Toute offre située au Burkina Faso (Ouagadougou, Bobo-Dioulasso, Koudougou, Sapouy, Matourkou, Banfora, Kaya, Dédougou, provinces, ONG/institutions au BF).
     b) Tout poste en Télétravail / Remote accessible mondialement, en Afrique ou EMEA ("city": "Télétravail (Remote)") ET réalisable en français ou en anglais (rejeter si une autre langue obligatoire comme allemand, néerlandais, japonais, espagnol est exigée dans le titre).
     c) Toute bourse d'études ("BOURSE"), fellowship ou compétition ("CONCOURS") internationale officiellement ouverte aux étudiants burkinabè ou à tous les pays africains ("city": "International (ouvert BF)").
   - REJETER ("isBurkinaFaso": false, "isLegitimate": false) :
     a) Tout emploi/stage nécessitant une présence physique dans un autre pays (ex: Paris, Abidjan, Dakar, Bamako, USA-only, Europe-only) ou marquée "International" sans lien réel avec le Burkina Faso ni mention explicite de télétravail.
     b) Toute bourse réservée à une liste fermée de pays qui n'inclut PAS le Burkina Faso (ex: "for Nigerians only", "Zambia, Zimbabwe and Malawi only", "Commonwealth countries only", "US citizens only").
     c) Tout poste télétravail exigeant impérativement une langue autre que français/anglais/arabe (ex: "German-speaking", "Dutch-speaking").

3. TOLÉRANCE ZÉRO POUR LES ARNAQUES (SCAMS) :
   - Toute demande d'argent pour postuler (frais de dossier, Orange Money, Moov Money, Wave, achat de badge/tenue, caution) est une ARNAQUE -> "isLegitimate": false.
   - Note : les frais officiels d'inscription aux concours publics de l'État burkinabè sur e-concours.gov.bf ou les timbres fiscaux officiels ne sont pas des arnaques, mais toute demande vers un numéro mobile personnel l'est.

4. TYPAGE STRICT ("type") :
   - "STAGE" : stage académique ou professionnel, internship, bénévolat/volontariat étudiant.
   - "EMPLOI" : CDI, CDD, premier emploi, poste junior/cadre, freelance, consultance.
   - "ALTERNANCE" : alternance / apprentissage.
   - "CONCOURS" : concours de recrutement public/institutionnel, hackathon, prix/compétition étudiante.
   - "BOURSE" : bourse d'études nationale ou internationale, fellowship, aide universitaire.

5. CARTOGRAPHIE DES FILIÈRES UAUBEN :
   Choisis OBLIGATOIREMENT la filière la plus pertinente parmi :
${taxonomyDescription}

   Ne choisis PAS "Génie informatique" par défaut : associe l'agriculture/élevage à "Agronomie", le BTP/mines à "Bâtiments et Travaux Publics (BTP)", les ONG/plaidoyer à "Management de l'humanitaire", la vente/commerce à "Marketing", l'énergie/froid à "Électricité industrielle", etc.

FORMAT DE RÉPONSE ATTENDU (UNIQUEMENT DU JSON VALIDE SANS TEXTE AVANT OU APRÈS) :
{
  "isLegitimate": true,
  "rejectionReason": null,
  "isBurkinaFaso": true,
  "title": "Intitulé clair du poste, concours ou bourse (max 180 car.)",
  "company": "Nom de l'entreprise, ONG, institution ou organisme (max 140 car.)",
  "departement": "Nom exact du département UAUBEN (parmi les 5 listés)",
  "filiere": "Nom exact de la filière UAUBEN (parmi la liste officielle)",
  "niveau": "Niveau recommandé court (ex: Licence 3 / Master, BAC+2, Tous niveaux)",
  "city": "Ville au Burkina Faso (ex: Bobo-Dioulasso, Ouagadougou, Télétravail (Remote), ou International (ouvert BF))",
  "type": "STAGE",
  "description": "Résumé clair en français des missions, avantages ou programme (2 à 4 phrases).",
  "requirements": "Profil recherché, diplôme, compétences ou critères d'éligibilité.",
  "howToApply": "Modalités exactes de candidature en français (email, lien de candidature, ou lieu de dépôt).",
  "deadline": "YYYY-MM-DD"
}`;

  try {
    const response = await callOpportunityLLM([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Voici l'annonce brute à analyser :\n\n${rawText.slice(0, 7000)}` },
    ]);

    const content = response.choices[0]?.message?.content?.trim() || '{}';
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error("L'IA n'a pas retourné de JSON valide");
    }

    const parsed = JSON.parse(jsonMatch[0]);

    let opType: OpportunityType = OpportunityType.STAGE;
    if (parsed.type && Object.values(OpportunityType).includes(parsed.type)) {
      opType = parsed.type as OpportunityType;
    }

    let expiresAtDate: Date;
    let validDeadlineStr: string | undefined = undefined;
    if (parsed.deadline && !isNaN(Date.parse(parsed.deadline))) {
      const parsedDeadline = new Date(parsed.deadline);
      if (isDeadlineInPast(parsedDeadline)) {
        return {
          isLegitimate: false,
          rejectionReason: `Offre expirée (date limite dépassée : ${parsed.deadline})`,
          isBurkinaFaso: Boolean(parsed.isBurkinaFaso),
          title: safeTruncate(parsed.title, 195) || 'Offre expirée',
          company: safeTruncate(parsed.company, 145) || 'Organisme',
          departement: '',
          filiere: '',
          city: safeTruncate(parsed.city, 95) || 'Ouagadougou',
          type: opType,
          description: '',
          howToApply: '',
          deadline: parsed.deadline,
          expiresAt: parsedDeadline.toISOString(),
        };
      }
      expiresAtDate = new Date(parsedDeadline);
      expiresAtDate.setHours(23, 59, 59, 999);
      validDeadlineStr = parsed.deadline;
    } else {
      expiresAtDate = new Date(Date.now() + 25 * 24 * 3600 * 1000);
    }

    const filiere = inferFiliere(parsed.filiere || '', `${parsed.title || ''} ${parsed.description || ''} ${rawText.slice(0, 500)}`);
    const departement = findDepartementForFiliere(filiere);

    return {
      isLegitimate: Boolean(parsed.isLegitimate && parsed.isBurkinaFaso),
      rejectionReason:
        parsed.rejectionReason ||
        (!parsed.isBurkinaFaso
          ? 'Offre située hors du Burkina Faso'
          : !parsed.isLegitimate
          ? 'Offre jugée non éligible ou expirée par le filtre IA'
          : undefined),
      isBurkinaFaso: Boolean(parsed.isBurkinaFaso),
      title: safeTruncate(parsed.title, 195) || 'Opportunité UAUBEN',
      company: safeTruncate(parsed.company, 145) || 'Entreprise partenaire',
      departement: safeTruncate(departement, 98) || departement,
      filiere: safeTruncate(filiere, 98) || filiere,
      niveau: safeTruncate(parsed.niveau, 48) || 'Tous niveaux',
      city: safeTruncate(parsed.city, 95) || 'Ouagadougou',
      type: opType,
      description: parsed.description || rawText.substring(0, 300),
      requirements: parsed.requirements || undefined,
      howToApply: parsed.howToApply || 'Consulter le lien ou les coordonnées fournies dans l\'annonce.',
      deadline: validDeadlineStr,
      expiresAt: expiresAtDate.toISOString(),
    };
  } catch (error: any) {
    console.error('[Opportunity AI] Erreur de classification:', error);
    throw new Error(`Échec analyse opportunité : ${error.message}`);
  }
}

/**
 * Enregistre une opportunité dans la base de données (avec troncature sûre des champs)
 */
export async function createOpportunityRecord(data: {
  title: string;
  company: string;
  filiere: string;
  departement?: string;
  niveau?: string;
  city?: string;
  type?: OpportunityType;
  description: string;
  requirements?: string;
  howToApply: string;
  sourceUrl?: string;
  sourcePlatform?: string;
  deadline?: Date | string;
  expiresAt?: Date | string;
}) {
  const expiresAt = data.expiresAt
    ? new Date(data.expiresAt)
    : new Date(Date.now() + 25 * 24 * 3600 * 1000);

  const deadline = data.deadline ? new Date(data.deadline) : null;
  const resolvedFiliere = inferFiliere(data.filiere, `${data.title} ${data.description}`);
  const resolvedDepartement = data.departement || findDepartementForFiliere(resolvedFiliere);

  return await prisma.opportunity.create({
    data: {
      title: safeTruncate(data.title, 195) || 'Opportunité UAUBEN',
      company: safeTruncate(data.company, 145) || 'Entreprise partenaire',
      filiere: safeTruncate(resolvedFiliere, 98) || resolvedFiliere,
      departement: safeTruncate(resolvedDepartement, 98),
      niveau: safeTruncate(data.niveau, 48),
      city: safeTruncate(data.city, 95) || 'Ouagadougou',
      type: data.type || OpportunityType.STAGE,
      description: data.description,
      requirements: data.requirements,
      howToApply: data.howToApply,
      sourceUrl: normalizeSourceUrl(data.sourceUrl),
      sourcePlatform: safeTruncate(data.sourcePlatform, 48) || 'AUTRE',
      deadline,
      expiresAt,
      status: EntityStatus.ACTIVE,
    },
  });
}

/**
 * Analyse et enregistre automatiquement une annonce brute (Scraping ou Ingestion Admin)
 * avec contrôle anti-doublon AVANT et APRÈS appel LLM + blocage des offres expirées.
 */
export async function ingestRawOpportunity(
  rawText: string,
  sourcePlatform: string = 'AUTRE',
  sourceUrl?: string
): Promise<{
  success: boolean;
  isDuplicate?: boolean;
  existingId?: string;
  rejectionReason?: string;
  opportunity?: any;
  classified?: ClassifiedOpportunity;
}> {
  const normalizedUrl = normalizeSourceUrl(sourceUrl);

  // 1. Contrôle anti-doublon rapide par URL avant même d'appeler Gemini
  if (normalizedUrl) {
    const existingByUrl = await findDuplicateBySourceUrl(normalizedUrl);
    if (existingByUrl) {
      return {
        success: false,
        isDuplicate: true,
        existingId: existingByUrl.id,
        rejectionReason: `Doublon détecté : cette URL est déjà enregistrée (${existingByUrl.title})`,
      };
    }
  }

  // 2. Classification IA + filtrage anti-arnaque & temporalité
  const classified = await classifyOpportunityWithAI(rawText);

  if (!classified.isLegitimate) {
    console.warn(`[Opportunity Ingestion] ⚠️ Offre rejetée : ${classified.rejectionReason}`);
    return {
      success: false,
      rejectionReason: classified.rejectionReason,
      classified,
    };
  }

  // 3. Contrôle anti-doublon sémantique (titre + entreprise / similarité)
  const existingByContent = await findDuplicateByContent({
    title: classified.title,
    company: classified.company,
    city: classified.city,
    type: classified.type,
  });

  if (existingByContent) {
    return {
      success: false,
      isDuplicate: true,
      existingId: existingByContent.id,
      rejectionReason: `Doublon détecté : offre similaire déjà active (${existingByContent.title} chez ${existingByContent.company})`,
      classified,
    };
  }

  // 4. Sauvegarde en base
  const saved = await createOpportunityRecord({
    title: classified.title,
    company: classified.company,
    filiere: classified.filiere,
    departement: classified.departement,
    niveau: classified.niveau,
    city: classified.city,
    type: classified.type,
    description: classified.description,
    requirements: classified.requirements,
    howToApply: classified.howToApply,
    sourceUrl: normalizedUrl,
    sourcePlatform,
    deadline: classified.deadline ? new Date(classified.deadline) : undefined,
    expiresAt: new Date(classified.expiresAt),
  });

  return {
    success: true,
    opportunity: saved,
    classified,
  };
}

/**
 * Archive automatiquement les opportunités dont expiresAt est dépassé.
 */
export async function archiveExpiredOpportunities(): Promise<number> {
  const result = await prisma.opportunity.updateMany({
    where: {
      status: EntityStatus.ACTIVE,
      expiresAt: { lt: new Date() },
    },
    data: {
      status: EntityStatus.ARCHIVED,
    },
  });
  return result.count;
}

/**
 * Récupère les opportunités actives filtrables
 */
export async function getActiveOpportunities(filters: {
  filiere?: string;
  departement?: string;
  city?: string;
  type?: OpportunityType;
  sourcePlatform?: string;
  search?: string;
  limit?: number;
  page?: number;
} = {}) {
  const now = new Date();
  const where: any = {
    status: EntityStatus.ACTIVE,
    expiresAt: { gt: now },
  };

  if (filters.filiere) {
    where.filiere = { contains: filters.filiere, mode: 'insensitive' };
  }
  if (filters.departement) {
    where.departement = { contains: filters.departement, mode: 'insensitive' };
  }
  if (filters.city) {
    where.city = { contains: filters.city, mode: 'insensitive' };
  }
  if (filters.type) {
    where.type = filters.type;
  }
  if (filters.sourcePlatform) {
    where.sourcePlatform = { equals: filters.sourcePlatform, mode: 'insensitive' };
  }
  if (filters.search) {
    where.OR = [
      { title: { contains: filters.search, mode: 'insensitive' } },
      { company: { contains: filters.search, mode: 'insensitive' } },
      { description: { contains: filters.search, mode: 'insensitive' } },
      { filiere: { contains: filters.search, mode: 'insensitive' } },
    ];
  }

  const limit = Math.min(filters.limit || 20, 200);
  const page = filters.page || 1;
  const skip = (page - 1) * limit;

  const [total, items] = await Promise.all([
    prisma.opportunity.count({ where }),
    prisma.opportunity.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { deadline: 'asc' }],
      skip,
      take: limit,
    }),
  ]);

  return {
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    items,
  };
}

const DEPARTMENT_QUERY_RULES: Array<{ departement: string; keywords: RegExp }> = [
  { departement: 'Sciences Juridiques et Politiques (UFR/SJP)', keywords: /\b(droit|juridique|juriste|sjp|avocat|notaire)\b/i },
  { departement: 'High Tech (ISIG International)', keywords: /\b(isig|informatique|info|dev|developpeur|télécom|telecom|réseau|reseau|électrique|électronique|data)\b/i },
  { departement: 'Sciences Économiques et de Gestion (UFR/SEG)', keywords: /\b(seg|gestion|économie|economie|finance|banque|comptab|marketing|rh|logistique|transport|assurance)\b/i },
  { departement: 'Sciences et Technologies (UFR/ST)', keywords: /\b(agronom|agriculture|élevage|elevage|btp|génie civil|architecture|urbanisme|environnement|bio-analyse|nutrition|agroalimentaire)\b/i },
  { departement: 'Communication, Journalisme et Arts (IMCJAC)', keywords: /\b(imcjac|communication|journalisme|psychologie|sociologie|anglais|anglophone|diplomatie|humanitaire|assistanat)\b/i },
];

function scoreOpportunityForQuery(op: any, fullQuery: string, queryNorm: string): number {
  let score = 0;

  const filiereNorm = normalizeComparisonText(op.filiere);
  const depNorm = normalizeComparisonText(op.departement);
  const titleNorm = normalizeComparisonText(op.title);
  const descNorm = normalizeComparisonText(op.description);
  const cityNorm = normalizeComparisonText(op.city);

  if (filiereNorm && queryNorm.includes(filiereNorm)) score += 14;
  if (depNorm && queryNorm.includes(depNorm)) score += 10;

  // Boost département large (ex: "droit" -> Droit privé, Droit public, Sciences juridiques)
  for (const depRule of DEPARTMENT_QUERY_RULES) {
    if (depRule.keywords.test(fullQuery) && op.departement === depRule.departement) {
      score += 8;
    }
  }

  // Synonymes par filière / domaine
  for (const rule of FILIERE_KEYWORD_RULES) {
    if (rule.keywords.test(fullQuery)) {
      if (op.filiere === rule.filiere) {
        score += 10;
      } else if (rule.keywords.test(`${op.title} ${op.description}`)) {
        score += 3;
      }
    }
  }

  // Filtre par ville / mode
  if (/\b(bobo|bobo-dioulasso|matourkou|sya)\b/i.test(fullQuery) && cityNorm.includes('bobo')) {
    score += 10;
  } else if (/\b(ouaga|ouagadougou)\b/i.test(fullQuery) && cityNorm.includes('ouaga')) {
    score += 7;
  } else if (/\b(remote|t[ée]l[ée]travail|en ligne|distance)\b/i.test(fullQuery) && (cityNorm.includes('remote') || cityNorm.includes('teletravail'))) {
    score += 9;
  }

  // Filtre par type d'opportunité
  if (/\b(bourse|bourses|scholarship|fellowship)\b/i.test(fullQuery) && op.type === OpportunityType.BOURSE) {
    score += 11;
  }
  if (/\b(concours|comp[ée]tition|hackathon)\b/i.test(fullQuery) && op.type === OpportunityType.CONCOURS) {
    score += 11;
  }
  if (/\b(stage|stages|stagiaire|stagiaires|internship)\b/i.test(fullQuery) && op.type === OpportunityType.STAGE) {
    score += 7;
  }
  if (/\b(emploi|emplois|travail|boulot|job|jobs|cdi|cdd|recrutement)\b/i.test(fullQuery) && op.type === OpportunityType.EMPLOI) {
    score += 5;
  }

  // Correspondance directe de mots-clés du titre
  const queryTokens = tokenizeSignificantWords(fullQuery);
  for (const qt of queryTokens) {
    if (qt.length >= 4 && (titleNorm.includes(qt) || descNorm.includes(qt))) {
      score += 3;
    }
  }

  return score;
}

function selectDiverseOpportunities(ops: any[], maxCount: number = 6): any[] {
  const selected: any[] = [];
  const usedIds = new Set<string>();

  // Prioriser une offre par type puis par grande ville si disponible
  const priorityBuckets: Array<(op: any) => boolean> = [
    (op) => op.type === OpportunityType.STAGE,
    (op) => normalizeComparisonText(op.city).includes('bobo'),
    (op) => op.type === OpportunityType.EMPLOI,
    (op) => op.type === OpportunityType.BOURSE,
    (op) => op.type === OpportunityType.CONCOURS,
    (op) => normalizeComparisonText(op.city).includes('remote') || normalizeComparisonText(op.city).includes('teletravail'),
  ];

  for (const predicate of priorityBuckets) {
    if (selected.length >= maxCount) break;
    const match = ops.find((op) => !usedIds.has(op.id) && predicate(op));
    if (match) {
      selected.push(match);
      usedIds.add(match.id);
    }
  }

  for (const op of ops) {
    if (selected.length >= maxCount) break;
    if (!usedIds.has(op.id)) {
      selected.push(op);
      usedIds.add(op.id);
    }
  }

  return selected;
}

/**
 * Détecte si l'étudiant cherche un stage, un emploi, une bourse ou un concours
 * et injecte les opportunités burkinabè actives correspondantes dans le contexte du bot WhatsApp.
 */
export async function getOpportunityInstitutionalContext(
  messageText?: string,
  conversationHistory: Array<{ role: string; content: string }> = []
): Promise<{ opportunityBlock: string; hasOpportunities: boolean }> {
  const recentHistoryText = conversationHistory.slice(-3).map((m) => m.content).join(' ');
  const fullQuery = `${messageText || ''} ${recentHistoryText}`.toLowerCase();

  const opportunityIntentRegex =
    /\b(stage|stages|stagiaire|stagiaires|emploi|emplois|recrute|recrutement|recrutements|embauche|embauches|offre|offres|boulot|job|jobs|alternance|alternances|concours|bourse|bourses|scholarship|fellowship|opportunit[ée]|opportunit[ée]s|opportunite|opportunites|postuler|candidature|candidatures|candidater|d[ée]poser cv|curriculum|travail|travailler|cv|t[ée]l[ée]travail|teletravail|remote|cdi|cdd|b[ée]n[ée]volat|volontariat|carri[èe]re)\b/i;
  const isOpportunityQuery = opportunityIntentRegex.test(fullQuery);

  const now = new Date();
  const activeOpportunities = await prisma.opportunity.findMany({
    where: {
      status: EntityStatus.ACTIVE,
      expiresAt: { gt: now },
    },
    orderBy: [{ createdAt: 'desc' }, { deadline: 'asc' }],
    take: 150,
  });

  if (!isOpportunityQuery) {
    return { opportunityBlock: '', hasOpportunities: activeOpportunities.length > 0 };
  }

  if (activeOpportunities.length === 0) {
    const emptyBlock = [
      '=== 💼 OPPORTUNITÉS DE STAGES, EMPLOIS, BOURSES & CONCOURS (BURKINA FASO) ===',
      '',
      '[CONSIGNE AUX ÉTUDIANTS] :',
      'Aucune offre active n\'est actuellement répertoriée dans la base UAUBEN.',
      'Si l\'étudiant demande des offres de stage, emploi, bourse ou concours, informe-le chaleureusement que de nouvelles offres vérifiées sont en cours de collecte par la coordination.',
      'Rappelle-lui de rester vigilant contre les arnaques : les vraies entreprises au Burkina Faso ne demandent JAMAIS d\'argent par Orange Money ou Moov Money pour postuler.',
      '',
      '---',
      '',
    ].join('\n');
    return { opportunityBlock: emptyBlock, hasOpportunities: false };
  }

  const queryNorm = normalizeComparisonText(fullQuery);
  const scored = activeOpportunities
    .map((op) => ({ op, score: scoreOpportunityForQuery(op, fullQuery, queryNorm) }))
    .sort((a, b) => b.score - a.score);

  const positiveMatches = scored.filter((item) => item.score > 0).map((item) => item.op);
  let opsToInject: any[];
  if (positiveMatches.length >= 6) {
    opsToInject = positiveMatches.slice(0, 6);
  } else if (positiveMatches.length > 0) {
    const used = new Set(positiveMatches.map((o) => o.id));
    const filler = selectDiverseOpportunities(
      activeOpportunities.filter((o) => !used.has(o.id)),
      6 - positiveMatches.length
    );
    opsToInject = [...positiveMatches, ...filler];
  } else {
    opsToInject = selectDiverseOpportunities(activeOpportunities, 6);
  }

  const opportunityBlock = [
    '=== 💼 OPPORTUNITÉS DE STAGES, EMPLOIS, BOURSES & CONCOURS (BURKINA FASO) ===',
    '',
    '[CONSIGNES STRICTES POUR LE BOT] :',
    '- Ces offres sont vérifiées, légitimes, actives et proviennent de sources burkinabè et internationales fiables.',
    '- PRIORITÉ ABSOLUE : Si l\'étudiant parle d\'opportunité, de stage, de travail, de bourse ou de concours, réponds DIRECTEMENT en lui proposant les offres concrètes listées ci-dessous. Ne lui demande JAMAIS s\'il cherche une inscription scolaire en Licence/Master ou sa nationalité, car sa demande concerne une insertion professionnelle ou une bourse/concours.',
    '- Présente les offres de façon claire, motivante et professionnelle (format WhatsApp : *gras*, puces •).',
    '- Donne précisément : l\'intitulé, l\'organisme/entreprise, la filière concernée, la ville/modalité, la date limite, le lien source et les modalités exactes pour postuler.',
    '- Rappelle impérativement cette règle de sécurité d\'or : "Ne payez jamais d\'argent (frais de dossier, Orange/Moov Money) pour postuler à une offre".',
    '',
    ...opsToInject.map((op) => {
      const deadlineStr = op.deadline
        ? ` | Date limite : ${new Date(op.deadline).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}`
        : '';
      return [
        `📌 [${op.type}] ${op.title} chez ${op.company} (${op.city})`,
        `   • Filière ciblée : ${op.filiere} [${op.departement || 'UAUBEN'}]`,
        `   • Niveau : ${op.niveau || 'Tous niveaux'}${deadlineStr}`,
        `   • Description : ${op.description}`,
        op.requirements ? `   • Profil / Critères : ${op.requirements}` : '',
        `   • Comment postuler : ${op.howToApply}`,
        op.sourceUrl ? `   • Source (${op.sourcePlatform}) : ${op.sourceUrl}` : `   • Source : ${op.sourcePlatform}`,
        '',
      ].filter(Boolean).join('\n');
    }),
    '---',
    '',
  ].join('\n');

  return { opportunityBlock, hasOpportunities: true };
}
