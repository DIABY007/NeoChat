import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import { EntityStatus, OpportunityType } from '@prisma/client';
import prisma from '../config/prisma';
import { getRelevantContext, searchKnowledgeDocuments } from './aiService';
import { buildAdminContextForLLM } from './adminContextService';

const API_KEY =
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_API_KEY ||
  process.env.OPENROUTER_API_KEY;
const isGemini = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
const BASE_URL =
  process.env.GEMINI_BASE_URL ||
  (isGemini
    ? 'https://generativelanguage.googleapis.com/v1beta/openai'
    : process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1');
const AI_MODEL =
  process.env.GEMINI_MODEL ||
  (isGemini
    ? 'gemini-3.1-flash-lite'
    : process.env.OPENROUTER_MODEL || 'gemini-3.1-flash-lite');
const FALLBACK_MODEL = 'gemini-3.5-flash';

const aiClient = API_KEY
  ? new OpenAI({
      apiKey: API_KEY,
      baseURL: BASE_URL,
    })
  : null;

export type WeeklySlotDay = 1 | 2 | 3 | 4 | 5;
export type WeeklySlotKey =
  | 'infos'
  | 'reglement'
  | 'opportunites'
  | 'debat'
  | 'methode';

interface WeeklySlotSpec {
  day: WeeklySlotDay;
  key: WeeklySlotKey;
  dayLabel: string;
  titlePrefix: string;
  defaultTag: '#Annonces' | '#Entraide' | '#Stages' | '#VieCampus' | '#Annales';
}

export const WEEKLY_SLOTS: Record<WeeklySlotDay, WeeklySlotSpec> = {
  1: {
    day: 1,
    key: 'infos',
    dayLabel: 'Lundi',
    titlePrefix: 'Point Infos & Échéances',
    defaultTag: '#Entraide',
  },
  2: {
    day: 2,
    key: 'reglement',
    dayLabel: 'Mardi',
    titlePrefix: 'Le Point Scolarité & Règlement',
    defaultTag: '#Entraide',
  },
  3: {
    day: 3,
    key: 'opportunites',
    dayLabel: 'Mercredi',
    titlePrefix: 'Sélection Stages & Opportunités',
    defaultTag: '#Stages',
  },
  4: {
    day: 4,
    key: 'debat',
    dayLabel: 'Jeudi',
    titlePrefix: 'Débat Campus & Filières',
    defaultTag: '#VieCampus',
  },
  5: {
    day: 5,
    key: 'methode',
    dayLabel: 'Vendredi',
    titlePrefix: 'Coup de pouce Examens & Carrière',
    defaultTag: '#Entraide',
  },
};

const CAMPUS_DEBATE_POOL = [
  {
    titre: "💡 [Débat Campus] L'IA dans les projets et mémoires à l'U-AUBEN : jusqu'où l'encadrer ?",
    contenu:
      "Entre gain de productivité (structuration, révisions, debug) et risque de perdre la maîtrise technique le jour de la soutenance, comment les étudiants de High Tech et de Business School devraient-ils utiliser l'IA dans leurs travaux académiques ?",
  },
  {
    titre: '🤝 [Débat Campus] Projets mixtes High Tech × Business School : bonne idée dès la Licence ?',
    contenu:
      "Sur le terrain, un logiciel ou une entreprise réussie demande autant du code/réseau que de la gestion, du marketing et du droit. Seriez-vous partants pour monter des binômes inter-filières dès les projets tutorés de L2/L3 ?",
  },
  {
    titre: '💼 [Débat Campus] Premier stage dès la Licence 2 ou attendre le stage obligatoire de L3 ?',
    contenu:
      "Certains étudiants commencent un stage d'observation ou un projet associatif dès la L1/L2 pour bâtir leur CV avant la soutenance de L3. Selon votre filière, quel est le meilleur moment pour se lancer sur le marché burkinabè ?",
  },
  {
    titre: '📚 [Débat Campus] Groupes de révision inter-promotions : présentiel ou sessions structurées en ligne ?',
    contenu:
      "À l'approche des devoirs et examens, qu'est-ce qui vous aide le plus à progresser sur les matières difficiles : les séances d'entraide entre L1/L2/L3 sur les annales du BGE ou les fiches résumées partagées ?",
  },
  {
    titre: '🚀 [Débat Campus] Quelles compétences pratiques manquent le plus avant d’entrer en entreprise à Bobo/Ouaga ?',
    contenu:
      "Au-delà des cours théoriques (Git, Excel avancé, comptabilité pratique, rédaction administrative, prise de parole...), quelle compétence concrète aimeriez-vous voir en atelier pratique au campus cette année ?",
  },
];

const METHOD_TIPS_POOL = [
  {
    tag: '#Entraide' as const,
    titre: '🎯 [Méthode Soutenance] Les 4 points que le jury vérifie dès les 5 premières minutes en L3/Master',
    contenu:
      "1. Problématique réelle : quel problème concret votre stage résout-il ?\n2. Méthodologie claire : pourquoi ces outils/normes et pas d'autres ?\n3. Résultats vérifiables : chiffres, captures, maquettes ou livrables réels.\n4. Recul critique : les limites de votre travail et les perspectives.\n\nAstuce : entraînez-vous à résumer votre rapport en 3 minutes chrono avant les diapositives.",
  },
  {
    tag: '#Entraide' as const,
    titre: '📘 [Méthode Examens] Comment exploiter efficacement les annales d’examens du BGE',
    contenu:
      "Ne vous contentez pas de lire les anciens sujets :\n• Faites d'abord une épreuve en conditions réelles (chrono sans support).\n• Repérez les chapitres qui reviennent d'une session à l'autre.\n• Comparez vos pistes avec vos camarades dans les débats sous chaque annale.\n• Validez les points flous directement avec les délégués ou enseignants.",
  },
  {
    tag: '#Entraide' as const,
    titre: '📄 [Prépa Stage] 4 erreurs courantes qui font rejeter un CV étudiant au Burkina Faso',
    contenu:
      "1. Envoyer un dossier générique sans mentionner le poste ni la filière exacte.\n2. Lister des cours suivis au lieu de projets concrets réalisés (TP, mini-apps, études de cas).\n3. Oublier un numéro joignable sur WhatsApp et une adresse email professionnelle.\n4. Ignorer les délais de dépôt : postulez toujours 48h avant la date limite affichée.",
  },
  {
    tag: '#Entraide' as const,
    titre: '🛡️ [Carrière & Vigilance] Réussir sa recherche de stage sans tomber dans les fausses offres',
    contenu:
      "Rappel pratique pour vos candidatures de fin de cycle :\n• Privilégiez les offres avec adresse institutionnelle, dépôt physique vérifiable ou portail officiel.\n• Préparez un dossier propre (CV 1 page + lettre de recommandation/demande de stage de l'U-AUBEN).\n• Règle d'or : aucune entreprise sérieuse ne demande de frais de dossier par Orange Money ou Moov Money.",
  },
];

let tablesReadyPromise: Promise<void> | null = null;
let autoWeeklyTimer: NodeJS.Timeout | null = null;

/**
 * Initialise les tables PostgreSQL dédiées au pont AubenConnect si elles n'existent pas encore.
 */
export async function ensureAubenTables(): Promise<void> {
  if (!tablesReadyPromise) {
    tablesReadyPromise = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_weekly_posts (
          id TEXT PRIMARY KEY,
          week_key TEXT NOT NULL,
          slot_day INTEGER NOT NULL,
          slot_key TEXT NOT NULL,
          tag TEXT NOT NULL,
          titre TEXT NOT NULL,
          contenu TEXT NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          status TEXT NOT NULL DEFAULT 'PUBLISHED',
          approval_code TEXT,
          approved_by TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          published_at TIMESTAMPTZ,
          UNIQUE(week_key, slot_day)
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_assistant_answers (
          id TEXT PRIMARY KEY,
          post_id TEXT UNIQUE NOT NULL,
          question TEXT NOT NULL,
          answer TEXT NOT NULL,
          confidence INTEGER NOT NULL,
          source_doc TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_community_posts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          author JSONB NOT NULL,
          tag TEXT NOT NULL,
          titre TEXT NOT NULL,
          contenu TEXT NOT NULL,
          file_url TEXT,
          file_type TEXT,
          file_name TEXT,
          file_size TEXT,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
          upvotes_count INTEGER NOT NULL DEFAULT 1,
          comments_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_community_comments (
          id TEXT PRIMARY KEY,
          post_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          author JSONB NOT NULL,
          contenu TEXT NOT NULL,
          is_official_answer BOOLEAN NOT NULL DEFAULT FALSE,
          confidence INTEGER,
          source_doc TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_users (
          id TEXT PRIMARY KEY,
          telephone TEXT UNIQUE NOT NULL,
          nom_complet TEXT NOT NULL,
          filiere TEXT NOT NULL,
          classe TEXT NOT NULL,
          campus TEXT NOT NULL DEFAULT 'bobo',
          role TEXT NOT NULL DEFAULT 'etudiant',
          avatar_url TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_otp_codes (
          telephone TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS auben_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    })().catch((err) => {
      tablesReadyPromise = null;
      throw err;
    });
  }
  return tablesReadyPromise;
}

async function callGeminiJSON(
  systemPrompt: string,
  userPrompt: string,
  maxTokens = 700,
  temperature = 0.1
): Promise<string> {
  if (!aiClient) {
    throw new Error('Clé API Gemini/OpenRouter non configurée dans NeoChat');
  }

  const run = (model: string) =>
    aiClient.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature,
      max_tokens: maxTokens,
    });

  try {
    const res = await run(AI_MODEL);
    return res.choices[0]?.message?.content?.trim() || '';
  } catch (err: any) {
    const retryable =
      err?.status === 503 ||
      err?.status === 429 ||
      /503|429|demand|rate/i.test(err?.message || '');
    if (retryable && AI_MODEL !== FALLBACK_MODEL) {
      const res = await run(FALLBACK_MODEL);
      return res.choices[0]?.message?.content?.trim() || '';
    }
    throw err;
  }
}

function parseJsonObject<T>(raw: string): T | null {
  try {
    const cleaned = raw
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim();
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    const slice =
      firstBrace !== -1 && lastBrace > firstBrace
        ? cleaned.slice(firstBrace, lastBrace + 1)
        : cleaned;
    return JSON.parse(slice) as T;
  } catch {
    return null;
  }
}

/**
 * Calcule la date et la semaine ISO courantes au fuseau du Burkina Faso (UTC+0).
 */
export function getBurkinaDateInfo(date = new Date()): {
  dayOfWeek: number; // 0=Dimanche, 1=Lundi .. 6=Samedi
  hour: number;
  weekKey: string;
  weekNumber: number;
  dateLabel: string;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Ouagadougou',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((p) => [p.type, p.value])
  );
  const year = parseInt(parts.year, 10);
  const month = parseInt(parts.month, 10);
  const day = parseInt(parts.day, 10);
  const hour = parseInt(parts.hour, 10);

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const dayOfWeek = utcDate.getUTCDay();

  // Calcul ISO week number
  const temp = new Date(utcDate.getTime());
  const isoDay = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - isoDay);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNumber = Math.ceil(
    ((temp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7
  );
  const weekKey = `${temp.getUTCFullYear()}-W${String(weekNumber).padStart(2, '0')}`;

  const dateLabel = utcDate.toLocaleDateString('fr-FR', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return { dayOfWeek, hour, weekKey, weekNumber, dateLabel };
}

async function getUaubenInstance() {
  return prisma.instance.findFirst({
    where: { instanceName: 'UAUBEN_SCHOOLL' },
    include: { knowledgeDocs: true },
  });
}

function extractKnowledgeChunks(
  knowledgeDocs: Array<{ id: string; name: string; type: string; content: string }>
): Array<{ text: string; source: string; index: number }> {
  const chunks: Array<{ text: string; source: string; index: number }> = [];
  for (const doc of knowledgeDocs) {
    try {
      const parsed = JSON.parse(doc.content);
      if (Array.isArray(parsed?.chunks)) {
        for (const chunk of parsed.chunks) {
          if (chunk?.text && chunk.text.trim().length > 60) {
            chunks.push({
              text: chunk.text.trim(),
              source: doc.name || 'Base officielle U-AUBEN',
              index: typeof chunk.index === 'number' ? chunk.index : chunks.length,
            });
          }
        }
      }
    } catch {
      if (doc.content && doc.content.trim().length > 60) {
        chunks.push({
          text: doc.content.trim(),
          source: doc.name || 'Base officielle U-AUBEN',
          index: chunks.length,
        });
      }
    }
  }
  return chunks.sort((a, b) => a.index - b.index);
}

/**
 * Envoie un message WhatsApp via Evolution API avec routage intelligent pour éviter l'auto-envoi de System.
 */
async function sendWhatsAppNotification(phone: string, text: string): Promise<boolean> {
  const evolutionUrl = process.env.EVOLUTION_API_URL || 'http://localhost:8080';
  const apiKey = process.env.EVOLUTION_API_KEY || '';
  const clean = phone.replace(/[^0-9]/g, '');
  const formatted = clean.startsWith('226') ? clean : `226${clean}`;
  const instances = formatted.endsWith('56636039')
    ? ['UAUBEN_SCHOOLL', 'System']
    : ['System', 'UAUBEN_SCHOOLL'];

  for (const inst of instances) {
    try {
      const res = await axios.post(
        `${evolutionUrl}/message/sendText/${inst}`,
        { number: formatted, text },
        {
          headers: { apikey: apiKey, 'Content-Type': 'application/json' },
          timeout: 5000,
        }
      );
      if (res.status >= 200 && res.status < 300 && !res.data?.error) {
        return true;
      }
    } catch {
      // Essayer l'instance suivante
    }
  }
  return false;
}

/**
 * Interroge le moteur RAG réel de UAUBEN_SCHOOLL pour certifier une réponse sur AubenConnect.
 */
export async function askAssistantForAubenConnect(params: {
  postId?: string;
  question: string;
  title?: string;
  filiere?: string;
  niveau?: string;
}) {
  await ensureAubenTables();

  const fullQuestion = [
    params.title,
    params.question,
    params.filiere ? `(Filière : ${params.filiere})` : '',
    params.niveau ? `(Niveau : ${params.niveau})` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const instance = await getUaubenInstance();
  if (!instance) {
    return {
      answered: false,
      reason: 'Instance UAUBEN_SCHOOLL introuvable dans NeoChat',
    };
  }

  const knowledgeDocs = instance.knowledgeDocs || [];
  const [knowledgeResults, vectorRes, adminContextBlock] = await Promise.all([
    knowledgeDocs.length > 0
      ? searchKnowledgeDocuments(fullQuestion, knowledgeDocs, 0.22, 5)
      : Promise.resolve([]),
    getRelevantContext(fullQuestion, instance.userId, 0.22, 4).catch(() => ({
      context: '',
      sources: [],
    })),
    buildAdminContextForLLM(fullQuestion, []).catch(() => ''),
  ]);

  const knowledgeText = knowledgeResults
    .map(
      (r, idx) =>
        `[Doc ${idx + 1} : ${r.source} | Similarité ${(r.similarity * 100).toFixed(1)}%]\n${r.text}`
    )
    .join('\n\n---\n\n');

  const combinedContext = [
    adminContextBlock,
    instance.systemPrompt
      ? `=== INSTRUCTIONS & FAITS U-AUBEN ===\n${instance.systemPrompt}`
      : '',
    knowledgeText ? `=== BASE DOCUMENTAIRE U-AUBEN ===\n${knowledgeText}` : '',
    vectorRes.context ? `=== DOCUMENTS VECTORIELS ===\n${vectorRes.context}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  if (!combinedContext.trim()) {
    return { answered: false, reason: 'Aucun contexte officiel trouvé' };
  }

  const minConfidence = parseInt(
    process.env.AUBEN_CONFIDENCE_THRESHOLD || '88',
    10
  );

  const systemPrompt = `Tu es Assistant UAUBEN, l'agent résident certifié de l'Université Aube Nouvelle (U-AUBEN) sur la plateforme web AubenConnect.

RÈGLE CRITIQUE ANTI-HALLUCINATION :
- Tu réponds UNIQUEMENT si la réponse exacte figure explicitement dans le CONTEXTE fourni ci-dessous.
- Si une information (date, montant, règle, contact, procédure, offre) manque, est ambiguë ou n'est pas couverte par le contexte, mets "shouldAnswer": false et "confidence" <= 60.
- Attribue un score "confidence" entre 90 et 99 UNIQUEMENT lorsque le fait est explicitement vérifiable dans les documents/annonces/emplois du temps/opportunités fournis.
- Rédige en français clair pour une interface web (pas de formatage Markdown *gras* style WhatsApp, pas de phrase "un administrateur va vous contacter", pas de lien d'invitation WhatsApp externe).
- Cite précisément la source dans "sourceDoc" (ex: "Base Officielle U-AUBEN • Connaissance Campus", "Administration U-AUBEN", "Emplois du temps U-AUBEN", ou "Agrégateur Stages U-AUBEN").

Renvoie STRICTEMENT un objet JSON valide sans texte autour :
{
  "shouldAnswer": true | false,
  "confidence": 0..100,
  "answer": "Réponse concise et vérifiée (2 à 5 phrases max)",
  "sourceDoc": "Nom de la source officielle"
}`;

  const raw = await callGeminiJSON(
    systemPrompt,
    `CONTEXTE OFFICIEL :\n${combinedContext.slice(0, 24000)}\n\nQUESTION ÉTUDIANTE :\n${fullQuestion}`,
    600,
    0.1
  );

  const parsed = parseJsonObject<{
    shouldAnswer?: boolean;
    confidence?: number;
    answer?: string;
    sourceDoc?: string;
  }>(raw);

  const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed?.confidence || 0))));
  const answer = (parsed?.answer || '').trim();
  const sourceDoc = (parsed?.sourceDoc || 'Base Officielle U-AUBEN (NeoChat RAG)').trim();
  const isUncertainText =
    /je ne sais pas|pas d'information|aucune information|administrateur.*notifié/i.test(
      answer
    );

  if (!parsed?.shouldAnswer || !answer || isUncertainText || confidence < minConfidence) {
    return {
      answered: false,
      confidence,
      reason: 'Confiance insuffisante par rapport aux documents officiels (< seuil)',
    };
  }

  const answerId = `ans-${uuidv4()}`;
  if (params.postId) {
    await prisma.$executeRaw`
      INSERT INTO auben_assistant_answers (id, post_id, question, answer, confidence, source_doc)
      VALUES (${answerId}, ${params.postId}, ${fullQuestion}, ${answer}, ${confidence}, ${sourceDoc})
      ON CONFLICT (post_id) DO UPDATE SET
        answer = EXCLUDED.answer,
        confidence = EXCLUDED.confidence,
        source_doc = EXCLUDED.source_doc,
        created_at = NOW();
    `;
  }

  return {
    answered: true,
    official_answer: {
      id: answerId,
      post_id: params.postId || '',
      user_id: 'user-neochat',
      author: {
        id: 'user-neochat',
        telephone: '+226 00 00 00 00',
        nom_complet: 'Assistant UAUBEN (Agent Résident IA)',
        filiere: 'Intelligence Campus',
        classe: 'Système Certifié',
        campus: 'bobo' as const,
        role: 'bot' as const,
        avatar_url: '/avatars/neochat.png',
        created_at: new Date().toISOString(),
      },
      contenu: answer,
      is_official_answer: true,
      confidence,
      source_doc: sourceDoc,
      created_at: "À l'instant",
    },
  };
}

/**
 * Modère un post ou commentaire étudiant via Gemini Flash (avec garde-fou NeoShop).
 */
export async function moderateAubenContent(params: {
  text: string;
  mode?: string;
}): Promise<{ status: 'OK' | 'COMMERCIAL' | 'REJECTED'; reason?: string; engine: 'gemini' | 'rules' }> {
  const text = (params.text || '').trim();
  const lower = text.toLowerCase();

  // Pré-contrôle déterministe rapide
  const severeInsults = /\b(connard|salope|putain|enculé|idiot|voleur|incompétent|escroc)\b/i;
  if (severeInsults.test(lower)) {
    return {
      status: 'REJECTED',
      reason:
        'Modération Gemini Flash : Votre message contient des propos déplacés ou diffamatoires. Merci de rester respectueux envers la communauté et le corps professoral.',
      engine: 'rules',
    };
  }

  if (params.mode !== 'stage') {
    const commercialSignals =
      /\b(à vendre|a vendre|je vends|prix\s*[:=]?\s*\d+|fcfa|livraison gratuite|iphone|mèche|mèches|chaussures à vendre)\b/i;
    if (commercialSignals.test(lower)) {
      return {
        status: 'COMMERCIAL',
        reason:
          "Ce feed est réservé à l'entraide académique. Pour vendre un article commercial à la communauté étudiante, publiez-le gratuitement sur NeoShop !",
        engine: 'rules',
      };
    }
  }

  if (!aiClient || text.length < 4) {
    return { status: 'OK', engine: 'rules' };
  }

  try {
    const systemPrompt = `Tu es le modérateur temps réel de la plateforme universitaire AubenConnect (U-AUBEN).
Classe le texte en JSON strict : { "status": "OK" | "COMMERCIAL" | "REJECTED", "reason": string }.
- "COMMERCIAL" : vente d'articles personnels/commerciaux (téléphones, vêtements, nourriture, prestations payantes). ATTENTION : si mode="${params.mode || 'opinion'}" vaut "stage", une offre de stage ou d'emploi légitime est "OK" (pas COMMERCIAL).
- "REJECTED" : insultes, diffamation visant nommément des enseignants/responsables, discours haineux, incitation à la triche aux examens.
- "OK" : questions académiques, débats constructifs, critiques polies sur les infrastructures campus ("climatiseur en panne"), partages d'épreuves ou offres de stage.`;

    const raw = await callGeminiJSON(systemPrompt, text.slice(0, 2000), 180, 0);
    const parsed = parseJsonObject<{ status?: string; reason?: string }>(raw);
    if (parsed?.status === 'COMMERCIAL') {
      return {
        status: 'COMMERCIAL',
        reason:
          parsed.reason ||
          "Ce feed est réservé à l'entraide académique. Publiez votre article sur NeoShop !",
        engine: 'gemini',
      };
    }
    if (parsed?.status === 'REJECTED') {
      return {
        status: 'REJECTED',
        reason:
          parsed.reason ||
          'Modération Gemini Flash : Contenu non conforme à la charte de respect du campus.',
        engine: 'gemini',
      };
    }
    return { status: 'OK', engine: 'gemini' };
  } catch {
    return { status: 'OK', engine: 'rules' };
  }
}

async function buildWeeklyPostDraft(
  slotDay: WeeklySlotDay,
  weekNumber: number
): Promise<{
  tag: WeeklySlotSpec['defaultTag'];
  titre: string;
  contenu: string;
  sourceDoc: string;
  metadata: Record<string, any>;
}> {
  const spec = WEEKLY_SLOTS[slotDay];
  const now = new Date();

  if (slotDay === 1) {
    // Lundi : Point Infos & Échéances (uniquement sur sources réelles en DB)
    const [annonces, schedules, urgentOpps] = await Promise.all([
      prisma.annonceExpress.findMany({
        where: {
          status: 'ACTIVE',
          OR: [{ expiresAt: { gt: now } }, { expiresAt: null }],
        },
        orderBy: { createdAt: 'desc' },
        take: 4,
      }),
      prisma.schedule.findMany({
        where: { status: 'ACTIVE', expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      prisma.opportunity.findMany({
        where: {
          status: EntityStatus.ACTIVE,
          expiresAt: { gt: now },
          deadline: {
            gte: now,
            lte: new Date(now.getTime() + 10 * 86400000),
          },
        },
        orderBy: { deadline: 'asc' },
        take: 3,
      }),
    ]);

    const lines: string[] = [];
    if (annonces.length > 0) {
      lines.push('📢 Annonces & notes actives :');
      for (const a of annonces) {
        lines.push(`• ${a.title || 'Note campus'} : ${a.message.slice(0, 180)}`);
      }
    }
    if (schedules.length > 0) {
      lines.push(
        `📅 Emplois du temps disponibles cette semaine : ${schedules
          .map((s) => `${s.filiere} (${s.niveau})`)
          .join(', ')}.`
      );
    }
    if (urgentOpps.length > 0) {
      lines.push('⏳ Échéances Stages / Emplois cette semaine :');
      for (const o of urgentOpps) {
        const dl = o.deadline
          ? new Date(o.deadline).toLocaleDateString('fr-FR')
          : 'Imminent';
        lines.push(`• ${o.title} — ${o.company} (${o.city}) | Délai : ${dl}`);
      }
    }

    if (lines.length > 0) {
      return {
        tag: annonces.length > 0 ? '#Annonces' : '#Entraide',
        titre: `📌 [Point Hebdo] Infos & échéances de la semaine sur le campus`,
        contenu: `${lines.join('\n')}\n\nPosez vos questions en commentaire ou directement à l'Assistant UAUBEN sur WhatsApp.`,
        sourceDoc: 'Annonces & Base Active U-AUBEN (NeoChat)',
        metadata: {
          source: 'Assistant UAUBEN',
          source_doc: 'Annonces & Base Active U-AUBEN',
          slotKey: spec.key,
          dayLabel: spec.dayLabel,
          autoGenerated: true,
        },
      };
    }

    // Fallback sourcé sur Connaissance 14 si aucune annonce active cette semaine
    const inst = await getUaubenInstance();
    const chunks = inst ? extractKnowledgeChunks(inst.knowledgeDocs || []) : [];
    const fallbackChunk = chunks[0]?.text || '';
    if (fallbackChunk && aiClient) {
      const raw = await callGeminiJSON(
        `Rédige un court rappel pratique de début de semaine pour les étudiants U-AUBEN basé STRICTEMENT sur le texte fourni. Aucune invention. JSON strict: { "titre": string, "contenu": string }`,
        fallbackChunk.slice(0, 2500),
        400,
        0.1
      );
      const parsed = parseJsonObject<{ titre?: string; contenu?: string }>(raw);
      if (parsed?.titre && parsed?.contenu) {
        return {
          tag: '#Entraide',
          titre: `📌 [Rappel Campus] ${parsed.titre.replace(/^📌\s*/, '')}`,
          contenu: `${parsed.contenu}\n\nSource : Base Officielle U-AUBEN Bobo-Dioulasso.`,
          sourceDoc: 'Base Officielle U-AUBEN • Connaissance Campus',
          metadata: {
            source: 'Assistant UAUBEN',
            source_doc: 'Base Officielle U-AUBEN',
            slotKey: spec.key,
            dayLabel: spec.dayLabel,
            autoGenerated: true,
          },
        };
      }
    }

    return {
      tag: '#Entraide',
      titre: '📌 [Point Semaine] Rappels d’organisation & accès aux ressources campus',
      contenu:
        "Bonne reprise de semaine à toutes les promotions (L1 à Master) !\n• Retrouvez les anciens sujets numérisés dans l'onglet Annales BGE.\n• Consultez l'onglet Stages Burkina mis à jour automatiquement.\n• Posez vos questions académiques dans #Entraide pour obtenir une réponse sourcée.",
      sourceDoc: 'AubenConnect • Guide Campus',
      metadata: {
        source: 'Assistant UAUBEN',
        source_doc: 'AubenConnect • Guide Campus',
        slotKey: spec.key,
        dayLabel: spec.dayLabel,
        autoGenerated: true,
      },
    };
  }

  if (slotDay === 2) {
    // Mardi : Le Point Règlement & Procédures (depuis Connaissance 14 de UAUBEN_SCHOOLL)
    const inst = await getUaubenInstance();
    const chunks = inst ? extractKnowledgeChunks(inst.knowledgeDocs || []) : [];
    const usable = chunks.filter((c) => c.text.length > 140);
    const chosen = usable.length > 0 ? usable[weekNumber % usable.length] : null;

    if (chosen && aiClient) {
      const raw = await callGeminiJSON(
        `Tu rédiges la rubrique hebdomadaire "Le Point Scolarité & Règlement" pour les étudiants de l'U-AUBEN.
RÈGLES ABSOLUES :
- Utilise EXCLUSIVEMENT les faits présents dans l'extrait officiel fourni.
- N'invente aucune date, aucun montant ni aucune règle absente de l'extrait.
- Sois concis (3 à 6 lignes claires).
Retourne STRICTEMENT du JSON : { "titre": string, "contenu": string }`,
        `EXTRAIT OFFICIEL (${chosen.source}) :\n${chosen.text.slice(0, 3000)}`,
        450,
        0.15
      );
      const parsed = parseJsonObject<{ titre?: string; contenu?: string }>(raw);
      if (parsed?.titre && parsed?.contenu) {
        return {
          tag: '#Entraide',
          titre: `📘 [Point Règlement] ${parsed.titre.replace(/^📘\s*(\[Point Règlement\]\s*)?/i, '')}`,
          contenu: `${parsed.contenu}\n\n📚 Source : ${chosen.source} (U-AUBEN).`,
          sourceDoc: `${chosen.source} (U-AUBEN)`,
          metadata: {
            source: 'Assistant UAUBEN',
            source_doc: `${chosen.source} (U-AUBEN)`,
            slotKey: spec.key,
            dayLabel: spec.dayLabel,
            autoGenerated: true,
          },
        };
      }
    }

    return {
      tag: '#Entraide',
      titre: '📘 [Point Règlement] Rappel sur les conditions académiques à l’U-AUBEN',
      contenu:
        chosen?.text.slice(0, 420) ||
        "Consultez régulièrement la scolarité et les circulaires officielles pour vérifier les conditions de validation, les délais de dépôt de convention de stage et le calendrier des évaluations.",
      sourceDoc: chosen?.source || 'Base Officielle U-AUBEN',
      metadata: {
        source: 'Assistant UAUBEN',
        source_doc: chosen?.source || 'Base Officielle U-AUBEN',
        slotKey: spec.key,
        dayLabel: spec.dayLabel,
        autoGenerated: true,
      },
    };
  }

  if (slotDay === 3) {
    // Mercredi : Sélection Stages & Opportunités (données réelles de prisma.opportunity)
    const ops = await prisma.opportunity.findMany({
      where: { status: EntityStatus.ACTIVE, expiresAt: { gt: now } },
      orderBy: [{ createdAt: 'desc' }, { deadline: 'asc' }],
      take: 30,
    });

    const picked: typeof ops = [];
    const seenIds = new Set<string>();
    const pickFirst = (pred: (o: (typeof ops)[number]) => boolean) => {
      const found = ops.find((o) => !seenIds.has(o.id) && pred(o));
      if (found) {
        picked.push(found);
        seenIds.add(found.id);
      }
    };

    pickFirst((o) => o.type === OpportunityType.STAGE);
    pickFirst((o) => /bobo/i.test(o.city));
    pickFirst((o) => o.type === OpportunityType.EMPLOI || o.type === OpportunityType.BOURSE);
    for (const o of ops) {
      if (picked.length >= 3) break;
      if (!seenIds.has(o.id)) {
        picked.push(o);
        seenIds.add(o.id);
      }
    }

    if (picked.length > 0) {
      const uniqueCities = [...new Set(picked.map((p) => p.city))];
      const blocks = picked.map((o, idx) => {
        const dl = o.deadline
          ? new Date(o.deadline).toLocaleDateString('fr-FR')
          : 'Voir annonce';
        return `${idx + 1}. [${o.type}] ${o.title} — ${o.company} (${o.city})\n   Filière : ${o.filiere} | Délai : ${dl}\n   Postuler : ${o.howToApply.slice(0, 140)}`;
      });

      return {
        tag: '#Stages',
        titre: `💼 [Sélection Mercredi] ${picked.length} opportunités vérifiées pour les étudiants U-AUBEN`,
        contenu: `${blocks.join('\n\n')}\n\n🛡️ Rappel sécurité : ne versez jamais de frais (Orange/Moov Money) pour postuler. Retrouvez toutes les offres actives dans l'onglet Stages Burkina.`,
        sourceDoc: 'Agrégateur Opportunités Burkina (NeoChat)',
        metadata: {
          entreprise: picked[0].company,
          lieu: uniqueCities.join(' / '),
          deadline: picked[0].deadline
            ? new Date(picked[0].deadline).toLocaleDateString('fr-FR')
            : 'Cette semaine',
          source: 'Agrégateur NeoChat',
          source_doc: 'Agrégateur Opportunités Burkina (NeoChat)',
          slotKey: spec.key,
          dayLabel: spec.dayLabel,
          autoGenerated: true,
        },
      };
    }

    return {
      tag: '#Stages',
      titre: '💼 [Sélection Mercredi] Veille Stages & Premiers Emplois Burkina',
      contenu:
        "La veille multi-sources (LeFaso.net, EmploisBurkina, portails partenaires) tourne en continu. Pensez à préparer votre CV et votre attestation de scolarité pour répondre dès la publication des prochaines offres.",
      sourceDoc: 'Agrégateur Opportunités Burkina',
      metadata: {
        source: 'Agrégateur NeoChat',
        slotKey: spec.key,
        dayLabel: spec.dayLabel,
        autoGenerated: true,
      },
    };
  }

  if (slotDay === 4) {
    // Jeudi : Débat Campus constructif
    const topic = CAMPUS_DEBATE_POOL[weekNumber % CAMPUS_DEBATE_POOL.length];
    return {
      tag: '#VieCampus',
      titre: topic.titre,
      contenu: `${topic.contenu}\n\nPartagez votre avis constructif en commentaire ci-dessous.`,
      sourceDoc: 'Animation Campus • Assistant UAUBEN',
      metadata: {
        source: 'Assistant UAUBEN',
        source_doc: 'Animation Campus • Assistant UAUBEN',
        slotKey: spec.key,
        dayLabel: spec.dayLabel,
        autoGenerated: true,
      },
    };
  }

  // Vendredi (5) : Coup de pouce Examens & Carrière
  const tip = METHOD_TIPS_POOL[weekNumber % METHOD_TIPS_POOL.length];
  return {
    tag: tip.tag,
    titre: tip.titre,
    contenu: tip.contenu,
    sourceDoc: 'Guide Réussite & Carrière • Assistant UAUBEN',
    metadata: {
      source: 'Assistant UAUBEN',
      source_doc: 'Guide Réussite & Carrière • Assistant UAUBEN',
      slotKey: spec.key,
      dayLabel: spec.dayLabel,
      autoGenerated: true,
    },
  };
}

/**
 * Génère (ou met à jour si force=true) le post automatique d'un jour ouvré (1=Lundi..5=Vendredi).
 */
export async function generateWeeklyAutoPost(options?: {
  dayOfWeek?: number;
  force?: boolean;
  mode?: 'auto' | 'approval';
  adminPhone?: string;
}) {
  await ensureAubenTables();
  const dateInfo = getBurkinaDateInfo();

  const targetDay = (options?.dayOfWeek ?? dateInfo.dayOfWeek) as number;
  if (targetDay < 1 || targetDay > 5) {
    return {
      skipped: true,
      reason: 'Week-end (aucun post automatique programmé samedi/dimanche)',
      weekKey: dateInfo.weekKey,
    };
  }

  const slotDay = targetDay as WeeklySlotDay;
  const existing = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_weekly_posts
    WHERE week_key = ${dateInfo.weekKey} AND slot_day = ${slotDay}
    LIMIT 1
  `;

  if (existing.length > 0 && !options?.force) {
    return {
      skipped: true,
      alreadyExists: true,
      post: existing[0],
    };
  }

  const draft = await buildWeeklyPostDraft(slotDay, dateInfo.weekNumber);
  const spec = WEEKLY_SLOTS[slotDay];
  const postId = existing[0]?.id || `weekly-${dateInfo.weekKey}-d${slotDay}`;
  const requireApproval = options?.mode === 'approval';
  const status = requireApproval ? 'PENDING_APPROVAL' : 'PUBLISHED';
  const approvalCode = requireApproval
    ? `AUBEN-${Math.floor(1000 + Math.random() * 9000)}`
    : null;

  await prisma.$executeRaw`
    INSERT INTO auben_weekly_posts (
      id, week_key, slot_day, slot_key, tag, titre, contenu, metadata, status, approval_code, published_at
    ) VALUES (
      ${postId},
      ${dateInfo.weekKey},
      ${slotDay},
      ${spec.key},
      ${draft.tag},
      ${draft.titre},
      ${draft.contenu},
      ${JSON.stringify(draft.metadata)}::jsonb,
      ${status},
      ${approvalCode},
      ${requireApproval ? null : new Date()}
    )
    ON CONFLICT (week_key, slot_day) DO UPDATE SET
      tag = EXCLUDED.tag,
      titre = EXCLUDED.titre,
      contenu = EXCLUDED.contenu,
      metadata = EXCLUDED.metadata,
      status = EXCLUDED.status,
      approval_code = EXCLUDED.approval_code,
      published_at = EXCLUDED.published_at;
  `;

  let whatsappSent = false;
  if (requireApproval && approvalCode) {
    const targetPhone =
      options?.adminPhone || process.env.AUBEN_ADMIN_PHONE || '22656636039';
    const previewMsg =
      `🤖 *AubenConnect • Validation 1-clic (${spec.dayLabel})*\n\n` +
      `📌 *${draft.titre}*\nTag : ${draft.tag}\n\n` +
      `${draft.contenu.slice(0, 600)}\n\n` +
      `✅ Répondez *OK ${approvalCode}* pour publier\n` +
      `❌ Répondez *NON ${approvalCode}* pour annuler`;
    whatsappSent = await sendWhatsAppNotification(targetPhone, previewMsg);
  }

  const saved = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_weekly_posts WHERE id = ${postId} LIMIT 1
  `;

  return {
    skipped: false,
    whatsappSent,
    post: saved[0],
  };
}

/**
 * Intercepte une commande WhatsApp de validation 1-clic (OK AUBEN-XXXX / NON AUBEN-XXXX).
 */
export async function handleWhatsAppApprovalCommand(
  senderPhone: string,
  messageText: string
): Promise<{ handled: boolean; reply?: string }> {
  const cleanMsg = (messageText || '').trim();
  const match = cleanMsg.match(
    /^(ok|valider|oui|non|rejeter|annuler)\s+(AUBEN-\d{3,6})$/i
  );
  if (!match) {
    return { handled: false };
  }

  const cleanPhone = senderPhone.replace(/[^0-9]/g, '');
  const adminRecord = await prisma.adminUser.findFirst({
    where: {
      status: 'ACTIVE',
      phoneNumber: { contains: cleanPhone.slice(-8) },
    },
  });
  const isSuperAdmin = cleanPhone.endsWith('56636039');
  if (!adminRecord && !isSuperAdmin) {
    return { handled: false };
  }

  await ensureAubenTables();
  const actionWord = match[1].toLowerCase();
  const code = match[2].toUpperCase();
  const approve = ['ok', 'valider', 'oui'].includes(actionWord);

  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_weekly_posts WHERE approval_code = ${code} LIMIT 1
  `;
  if (rows.length === 0) {
    return {
      handled: true,
      reply: `⚠️ Aucun brouillon AubenConnect trouvé avec le code *${code}*.`,
    };
  }

  const newStatus = approve ? 'PUBLISHED' : 'REJECTED';
  await prisma.$executeRaw`
    UPDATE auben_weekly_posts
    SET status = ${newStatus},
        approved_by = ${cleanPhone},
        published_at = ${approve ? new Date() : null}
    WHERE id = ${rows[0].id}
  `;

  return {
    handled: true,
    reply: approve
      ? `✅ *Publié sur AubenConnect !*\n\nLe post "${rows[0].titre}" est maintenant en ligne dans le feed.`
      : `🗑️ *Brouillon annulé.*\n\nLe post "${rows[0].titre}" ne sera pas publié.`,
  };
}

export async function listWeeklyPosts(limit = 20) {
  await ensureAubenTables();
  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_weekly_posts
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows;
}

export async function updateWeeklyPostStatus(
  id: string,
  status: 'PUBLISHED' | 'REJECTED' | 'PENDING_APPROVAL',
  approvedBy?: string
) {
  await ensureAubenTables();
  await prisma.$executeRaw`
    UPDATE auben_weekly_posts
    SET status = ${status},
        approved_by = COALESCE(${approvedBy || null}, approved_by),
        published_at = CASE WHEN ${status} = 'PUBLISHED' THEN COALESCE(published_at, NOW()) ELSE NULL END
    WHERE id = ${id}
  `;
  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_weekly_posts WHERE id = ${id} LIMIT 1
  `;
  return rows[0] || null;
}

export async function deleteWeeklyPost(id: string) {
  await ensureAubenTables();
  await prisma.$executeRaw`DELETE FROM auben_weekly_posts WHERE id = ${id}`;
  return true;
}

/**
 * Persistance communautaire de secours dans NeoChat PostgreSQL (si Supabase est indisponible).
 */
export async function upsertCommunityPost(post: any) {
  await ensureAubenTables();
  await prisma.$executeRaw`
    INSERT INTO auben_community_posts (
      id, user_id, author, tag, titre, contenu, file_url, file_type, file_name, file_size, metadata, is_pinned, upvotes_count, comments_count
    ) VALUES (
      ${post.id},
      ${post.user_id},
      ${JSON.stringify(post.author || {})}::jsonb,
      ${post.tag},
      ${post.titre},
      ${post.contenu},
      ${post.file_url || null},
      ${post.file_type || null},
      ${post.file_name || null},
      ${post.file_size || null},
      ${JSON.stringify(post.metadata || {})}::jsonb,
      ${Boolean(post.is_pinned)},
      ${Number(post.upvotes_count || 1)},
      ${Number(post.comments_count || 0)}
    )
    ON CONFLICT (id) DO UPDATE SET
      titre = EXCLUDED.titre,
      contenu = EXCLUDED.contenu,
      is_pinned = EXCLUDED.is_pinned,
      upvotes_count = EXCLUDED.upvotes_count,
      comments_count = EXCLUDED.comments_count;
  `;
}

export async function patchCommunityPost(
  id: string,
  updates: { is_pinned?: boolean; upvotes_count?: number }
) {
  await ensureAubenTables();
  if (typeof updates.is_pinned === 'boolean') {
    await prisma.$executeRaw`
      UPDATE auben_community_posts SET is_pinned = ${updates.is_pinned} WHERE id = ${id}
    `;
  }
  if (typeof updates.upvotes_count === 'number') {
    await prisma.$executeRaw`
      UPDATE auben_community_posts SET upvotes_count = ${updates.upvotes_count} WHERE id = ${id}
    `;
  }
}

export async function deleteCommunityPost(id: string) {
  await ensureAubenTables();
  await prisma.$executeRaw`DELETE FROM auben_community_comments WHERE post_id = ${id}`;
  await prisma.$executeRaw`DELETE FROM auben_assistant_answers WHERE post_id = ${id}`;
  await prisma.$executeRaw`DELETE FROM auben_community_posts WHERE id = ${id}`;
  await prisma.$executeRaw`DELETE FROM auben_weekly_posts WHERE id = ${id}`;
}

export async function listCommunityComments(postId: string) {
  await ensureAubenTables();
  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_community_comments
    WHERE post_id = ${postId}
    ORDER BY created_at ASC
  `;
  return rows.map((r) => ({
    id: r.id,
    post_id: r.post_id,
    user_id: r.user_id,
    author: r.author,
    contenu: r.contenu,
    is_official_answer: Boolean(r.is_official_answer),
    confidence: r.confidence || undefined,
    source_doc: r.source_doc || undefined,
    created_at: new Date(r.created_at).toLocaleString('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }),
  }));
}

export async function addCommunityComment(comment: {
  id: string;
  post_id: string;
  user_id: string;
  author: any;
  contenu: string;
}) {
  await ensureAubenTables();
  await prisma.$executeRaw`
    INSERT INTO auben_community_comments (id, post_id, user_id, author, contenu, is_official_answer)
    VALUES (${comment.id}, ${comment.post_id}, ${comment.user_id}, ${JSON.stringify(comment.author || {})}::jsonb, ${comment.contenu}, FALSE)
    ON CONFLICT (id) DO NOTHING;
  `;
  await prisma.$executeRaw`
    UPDATE auben_community_posts SET comments_count = comments_count + 1 WHERE id = ${comment.post_id}
  `;
}

/**
 * Retourne toutes les données live de NeoChat pour alimenter AubenConnect :
 * - posts hebdomadaires publiés par l'Assistant UAUBEN
 * - posts communautaires sauvegardés côté NeoChat
 * - opportunités actives burkinabè (Stages / Emplois / Bourses)
 * - annonces BGE / Administration actives
 * - réponses certifiées de l'Assistant indexées par post_id
 */
export async function getAubenFeedSyncData() {
  await ensureAubenTables();
  const now = new Date();

  const [weeklyRows, communityRows, answerRows, opportunities, annonces, metaRows] =
    await Promise.all([
      prisma.$queryRaw<Array<any>>`
        SELECT * FROM auben_weekly_posts
        WHERE status = 'PUBLISHED'
        ORDER BY COALESCE(published_at, created_at) DESC
        LIMIT 20
      `,
      prisma.$queryRaw<Array<any>>`
        SELECT * FROM auben_community_posts
        ORDER BY created_at DESC
        LIMIT 60
      `,
      prisma.$queryRaw<Array<any>>`
        SELECT * FROM auben_assistant_answers
        ORDER BY created_at DESC
        LIMIT 100
      `,
      prisma.opportunity.findMany({
        where: { status: EntityStatus.ACTIVE, expiresAt: { gt: now } },
        orderBy: [{ createdAt: 'desc' }, { deadline: 'asc' }],
        take: 25,
      }),
      prisma.annonceExpress.findMany({
        where: {
          status: 'ACTIVE',
          OR: [{ expiresAt: { gt: now } }, { expiresAt: null }],
        },
        include: {
          createdByAdmin: { select: { id: true, name: true, role: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      prisma.$queryRaw<Array<any>>`
        SELECT value FROM auben_meta WHERE key = 'seeded_posts_v1' LIMIT 1
      `,
    ]);

  const answersByPostId: Record<string, any> = {};
  for (const ans of answerRows) {
    answersByPostId[ans.post_id] = {
      id: ans.id,
      post_id: ans.post_id,
      user_id: 'user-neochat',
      author: {
        id: 'user-neochat',
        telephone: '+226 00 00 00 00',
        nom_complet: 'Assistant UAUBEN (Agent Résident IA)',
        filiere: 'Intelligence Campus',
        classe: 'Système Certifié',
        campus: 'bobo',
        role: 'bot',
        avatar_url: '/avatars/neochat.png',
        created_at: new Date(ans.created_at).toISOString(),
      },
      contenu: ans.answer,
      is_official_answer: true,
      confidence: ans.confidence,
      source_doc: ans.source_doc,
      created_at: new Date(ans.created_at).toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'short',
      }),
    };
  }

  return {
    weeklyPosts: weeklyRows.map((w) => ({
      id: w.id,
      user_id: 'user-neochat',
      author: {
        id: 'user-neochat',
        telephone: '+226 00 00 00 00',
        nom_complet: 'Assistant UAUBEN (Agent Résident IA)',
        filiere: 'Intelligence Campus',
        classe: 'Publication Auto-Sourcées',
        campus: 'bobo',
        role: 'bot',
        avatar_url: '/avatars/neochat.png',
        created_at: new Date(w.created_at).toISOString(),
      },
      tag: w.tag,
      titre: w.titre,
      contenu: w.contenu,
      metadata: w.metadata || {},
      is_pinned: false,
      upvotes_count: 1,
      comments_count: 0,
      created_at: new Date(w.published_at || w.created_at).toLocaleDateString('fr-FR', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
      }),
    })),
    communityPosts: communityRows.map((c) => ({
      id: c.id,
      user_id: c.user_id,
      author: c.author,
      tag: c.tag,
      titre: c.titre,
      contenu: c.contenu,
      file_url: c.file_url || undefined,
      file_type: c.file_type || undefined,
      file_name: c.file_name || undefined,
      file_size: c.file_size || undefined,
      metadata: c.metadata || {},
      is_pinned: Boolean(c.is_pinned),
      upvotes_count: Number(c.upvotes_count || 1),
      comments_count: Number(c.comments_count || 0),
      official_answer: answersByPostId[c.id],
      created_at: new Date(c.created_at).toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
    })),
    opportunities: opportunities.map((o) => ({
      id: `neochat-opp-${o.id}`,
      user_id: 'user-neochat',
      author: {
        id: 'user-neochat',
        telephone: '+226 00 00 00 00',
        nom_complet: 'Radar Stages U-AUBEN (NeoChat)',
        filiere: o.filiere,
        classe: 'Collecte Automatique',
        campus: /bobo/i.test(o.city) ? 'bobo' : 'ouaga',
        role: 'bot',
        avatar_url: '/avatars/neochat.png',
        created_at: new Date(o.createdAt).toISOString(),
      },
      tag: '#Stages',
      titre: `💼 [${o.city}] ${o.company} — ${o.title}`,
      contenu: [
        o.description,
        o.requirements ? `Profil : ${o.requirements}` : '',
        `Candidature : ${o.howToApply}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      metadata: {
        entreprise: o.company,
        lieu: o.city,
        filiere: o.filiere,
        deadline: o.deadline
          ? new Date(o.deadline).toLocaleDateString('fr-FR')
          : 'Voir annonce',
        source: o.sourcePlatform || 'NeoChat',
        sourceUrl: o.sourceUrl || undefined,
        howToApply: o.howToApply,
        opportunityType: o.type,
      },
      is_pinned: false,
      upvotes_count: 1,
      comments_count: 0,
      created_at: new Date(o.createdAt).toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'short',
      }),
    })),
    annonces: annonces.map((a) => {
      const isBge = a.createdByAdmin?.role === 'BGE';
      return {
        id: `neochat-annonce-${a.id}`,
        user_id: isBge ? 'user-bge' : 'user-admin',
        author: {
          id: isBge ? 'user-bge' : 'user-admin',
          telephone: '+226 70 00 00 01',
          nom_complet:
            a.createdByAdmin?.name ||
            (isBge ? 'Bureau Général des Étudiants (BGE)' : 'Administration U-AUBEN'),
          filiere: 'Administration Centrale',
          classe: isBge ? 'BGE' : 'Direction',
          campus: 'bobo',
          role: isBge ? 'bge' : 'admin',
          avatar_url: isBge ? '/avatars/bge.png' : '/avatars/auben.png',
          created_at: new Date(a.createdAt).toISOString(),
        },
        tag: '#Annonces',
        titre: `📢 ${a.title || 'Communication Officielle'}`,
        contenu: a.message,
        file_url: a.fileUrl || undefined,
        metadata: {
          source: isBge ? 'Direct BGE' : 'Administration',
        },
        is_pinned: !isBge,
        upvotes_count: 1,
        comments_count: 0,
        created_at: new Date(a.createdAt).toLocaleDateString('fr-FR', {
          day: '2-digit',
          month: 'short',
        }),
      };
    }),
    answersByPostId,
    isSeeded: metaRows.length > 0,
  };
}

const AUBEN_UPLOADS_DIR = path.join(__dirname, '../../uploads/auben-annales');

export function normalizeBurkinaPhone(raw: string): string {
  const clean = (raw || '').replace(/[^0-9]/g, '');
  if (!clean) return '';
  return clean.startsWith('226') ? clean : `226${clean}`;
}

function hashOtpCode(normalizedPhone: string, otpCode: string): string {
  const secret =
    process.env.AUBEN_BRIDGE_SECRET || process.env.CRON_SECRET || 'auben-otp-secret';
  return crypto
    .createHmac('sha256', secret)
    .update(`${normalizedPhone}:${otpCode}`)
    .digest('hex');
}

export async function storeAubenOtp(telephone: string, otpCode: string): Promise<void> {
  await ensureAubenTables();
  const normalized = normalizeBurkinaPhone(telephone);
  const hash = hashOtpCode(normalized, otpCode);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  await prisma.$executeRaw`
    INSERT INTO auben_otp_codes (telephone, code_hash, expires_at, attempts, created_at)
    VALUES (${normalized}, ${hash}, ${expiresAt}, 0, NOW())
    ON CONFLICT (telephone) DO UPDATE SET
      code_hash = EXCLUDED.code_hash,
      expires_at = EXCLUDED.expires_at,
      attempts = 0,
      created_at = NOW();
  `;
}

export async function verifyAubenOtpAndUpsertUser(params: {
  telephone: string;
  otpCode: string;
  nomComplet?: string;
  filiere?: string;
  classe?: string;
}): Promise<{ ok: boolean; error?: string; user?: any }> {
  await ensureAubenTables();
  const normalized = normalizeBurkinaPhone(params.telephone);
  const code = (params.otpCode || '').trim();
  if (!normalized || !code) {
    return { ok: false, error: 'Numéro et code OTP requis.' };
  }

  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_otp_codes WHERE telephone = ${normalized} LIMIT 1
  `;
  if (rows.length === 0) {
    return { ok: false, error: 'Aucun code OTP actif pour ce numéro. Veuillez en demander un nouveau.' };
  }

  const otpRow = rows[0];
  if (new Date(otpRow.expires_at).getTime() < Date.now()) {
    await prisma.$executeRaw`DELETE FROM auben_otp_codes WHERE telephone = ${normalized}`;
    return { ok: false, error: 'Code OTP expiré. Veuillez en demander un nouveau.' };
  }

  if (Number(otpRow.attempts || 0) >= 5) {
    return { ok: false, error: 'Trop de tentatives invalides. Veuillez demander un nouveau code.' };
  }

  const expectedHash = hashOtpCode(normalized, code);
  const actualBuf = Buffer.from(String(otpRow.code_hash), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const isMatch =
    actualBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(actualBuf, expectedBuf);

  if (!isMatch) {
    await prisma.$executeRaw`
      UPDATE auben_otp_codes SET attempts = attempts + 1 WHERE telephone = ${normalized}
    `;
    return { ok: false, error: 'Code OTP incorrect.' };
  }

  await prisma.$executeRaw`DELETE FROM auben_otp_codes WHERE telephone = ${normalized}`;

  const isSuperAdmin = normalized.endsWith('56636039');
  const suffix8 = normalized.slice(-8);
  const existingUsers = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_users
    WHERE RIGHT(regexp_replace(telephone, '[^0-9]', '', 'g'), 8) = ${suffix8}
    LIMIT 1
  `;
  const existing = existingUsers[0];
  const assignedRole = isSuperAdmin
    ? 'admin'
    : existing?.role || 'etudiant';
  const userId =
    existing?.id ||
    (isSuperAdmin ? 'user-superadmin-56636039' : `user-${normalized}`);
  const formattedDisplayPhone =
    existing?.telephone || `+226 ${suffix8}`;
  const fullName = isSuperAdmin
    ? params.nomComplet?.trim() || existing?.nom_complet || 'Kassamba Souleymane (Superadmin)'
    : params.nomComplet?.trim() || existing?.nom_complet || `Étudiant ${suffix8}`;
  const filiere = isSuperAdmin
    ? 'Administration Centrale & Informatique'
    : params.filiere?.trim() || existing?.filiere || 'Génie Logiciel';
  const classe = isSuperAdmin
    ? 'Superadministrateur'
    : params.classe?.trim() || existing?.classe || 'Licence 3';

  await prisma.$executeRaw`
    INSERT INTO auben_users (id, telephone, nom_complet, filiere, classe, campus, role, avatar_url)
    VALUES (${userId}, ${formattedDisplayPhone}, ${fullName}, ${filiere}, ${classe}, 'bobo', ${assignedRole}, ${isSuperAdmin ? '/avatars/auben.png' : existing?.avatar_url || null})
    ON CONFLICT (id) DO UPDATE SET
      nom_complet = EXCLUDED.nom_complet,
      filiere = EXCLUDED.filiere,
      classe = EXCLUDED.classe,
      role = ${assignedRole};
  `;

  const savedRows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_users WHERE id = ${userId} LIMIT 1
  `;
  return { ok: true, user: formatUserRow(savedRows[0]) };
}

function formatUserRow(u: any) {
  return {
    id: u.id,
    telephone: u.telephone,
    nom_complet: u.nom_complet,
    filiere: u.filiere,
    classe: u.classe,
    campus: u.campus === 'ouaga' ? 'ouaga' : 'bobo',
    role: u.role,
    avatar_url: u.avatar_url || undefined,
    created_at: new Date(u.created_at).toISOString(),
  };
}

export async function seedInitialAubenData(params: {
  users?: any[];
  posts?: any[];
}) {
  await ensureAubenTables();

  if (Array.isArray(params.users)) {
    const seededUsersMeta = await prisma.$queryRaw<Array<any>>`
      SELECT value FROM auben_meta WHERE key = 'seeded_users_v1' LIMIT 1
    `;
    if (seededUsersMeta.length === 0) {
      for (const u of params.users) {
        if (!u?.id || !u?.telephone) continue;
        await prisma.$executeRaw`
          INSERT INTO auben_users (id, telephone, nom_complet, filiere, classe, campus, role, avatar_url)
          VALUES (${u.id}, ${u.telephone}, ${u.nom_complet}, ${u.filiere}, ${u.classe}, ${u.campus || 'bobo'}, ${u.role || 'etudiant'}, ${u.avatar_url || null})
          ON CONFLICT (id) DO NOTHING;
        `;
      }
      await prisma.$executeRaw`
        INSERT INTO auben_meta (key, value) VALUES ('seeded_users_v1', '1') ON CONFLICT (key) DO NOTHING;
      `;
    }
  }

  if (Array.isArray(params.posts)) {
    const seededPostsMeta = await prisma.$queryRaw<Array<any>>`
      SELECT value FROM auben_meta WHERE key = 'seeded_posts_v1' LIMIT 1
    `;
    if (seededPostsMeta.length === 0) {
      for (const p of params.posts) {
        if (!p?.id || !p?.titre) continue;
        await prisma.$executeRaw`
          INSERT INTO auben_community_posts (
            id, user_id, author, tag, titre, contenu, file_url, file_type, file_name, file_size, metadata, is_pinned, upvotes_count, comments_count
          ) VALUES (
            ${p.id},
            ${p.user_id},
            ${JSON.stringify(p.author || {})}::jsonb,
            ${p.tag},
            ${p.titre},
            ${p.contenu},
            ${p.file_url || null},
            ${p.file_type || null},
            ${p.file_name || null},
            ${p.file_size || null},
            ${JSON.stringify(p.metadata || {})}::jsonb,
            ${Boolean(p.is_pinned)},
            ${Number(p.upvotes_count || 1)},
            ${Number(p.comments_count || 0)}
          ) ON CONFLICT (id) DO NOTHING;
        `;
        if (p.official_answer?.contenu) {
          await prisma.$executeRaw`
            INSERT INTO auben_assistant_answers (id, post_id, question, answer, confidence, source_doc)
            VALUES (
              ${p.official_answer.id || `ans-${p.id}`},
              ${p.id},
              ${p.contenu},
              ${p.official_answer.contenu},
              ${Number(p.official_answer.confidence || 95)},
              ${p.official_answer.source_doc || 'Administration U-AUBEN'}
            ) ON CONFLICT (post_id) DO NOTHING;
          `;
        }
      }
      await prisma.$executeRaw`
        INSERT INTO auben_meta (key, value) VALUES ('seeded_posts_v1', '1') ON CONFLICT (key) DO NOTHING;
      `;
    }
  }
}

export async function listAubenUsers() {
  await ensureAubenTables();
  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_users
    ORDER BY
      CASE role WHEN 'admin' THEN 1 WHEN 'bge' THEN 2 WHEN 'bot' THEN 3 ELSE 4 END,
      created_at DESC
    LIMIT 200
  `;
  return rows.map(formatUserRow);
}

export async function getAubenUserById(userId: string) {
  await ensureAubenTables();
  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT * FROM auben_users WHERE id = ${userId} LIMIT 1
  `;
  return rows[0] ? formatUserRow(rows[0]) : null;
}

export async function updateAubenUserRole(
  userId: string,
  newRole: 'etudiant' | 'bge' | 'admin'
) {
  await ensureAubenTables();
  await prisma.$executeRaw`
    UPDATE auben_users SET role = ${newRole} WHERE id = ${userId}
  `;
  const updated = await getAubenUserById(userId);
  if (updated) {
    await prisma.$executeRaw`
      UPDATE auben_community_posts
      SET author = ${JSON.stringify(updated)}::jsonb
      WHERE user_id = ${userId}
    `;
  }
  return updated;
}

export function saveAubenMediaBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  originalName?: string;
}): { filename: string; sizeKb: number } {
  if (!fs.existsSync(AUBEN_UPLOADS_DIR)) {
    fs.mkdirSync(AUBEN_UPLOADS_DIR, { recursive: true });
  }
  const extMap: Record<string, string> = {
    'image/webp': '.webp',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'application/pdf': '.pdf',
  };
  const ext = extMap[params.mimeType] || '.bin';
  const filename = `auben-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const target = path.join(AUBEN_UPLOADS_DIR, filename);
  fs.writeFileSync(target, params.buffer);
  return {
    filename,
    sizeKb: Math.max(1, Math.round(params.buffer.length / 1024)),
  };
}

export function resolveAubenMediaPath(filename: string): string | null {
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const full = path.join(AUBEN_UPLOADS_DIR, filename);
  if (!full.startsWith(AUBEN_UPLOADS_DIR) || !fs.existsSync(full)) {
    return null;
  }
  return full;
}

export async function getAubenBridgeStatus() {
  await ensureAubenTables();
  const now = new Date();
  const instance = await getUaubenInstance();
  const [opportunitiesCount, annoncesCount, schedulesCount, weeklyPosts] =
    await Promise.all([
      prisma.opportunity.count({
        where: { status: EntityStatus.ACTIVE, expiresAt: { gt: now } },
      }),
      prisma.annonceExpress.count({
        where: {
          status: 'ACTIVE',
          OR: [{ expiresAt: { gt: now } }, { expiresAt: null }],
        },
      }),
      prisma.schedule.count({
        where: { status: 'ACTIVE', expiresAt: { gt: now } },
      }),
      listWeeklyPosts(10),
    ]);

  const chunksCount = instance
    ? extractKnowledgeChunks(instance.knowledgeDocs || []).length
    : 0;
  const dateInfo = getBurkinaDateInfo();

  return {
    connected: Boolean(instance),
    instanceName: instance?.instanceName || 'UAUBEN_SCHOOLL',
    instanceStatus: instance?.status || 'UNKNOWN',
    isBotActive: Boolean(instance?.isBotActive),
    knowledgeChunksCount: chunksCount,
    activeOpportunitiesCount: opportunitiesCount,
    activeAnnoncesCount: annoncesCount,
    activeSchedulesCount: schedulesCount,
    currentWeekKey: dateInfo.weekKey,
    currentDayOfWeek: dateInfo.dayOfWeek,
    weeklyPosts,
  };
}

/**
 * Démarre le scheduler automatique Lundi -> Vendredi (hors week-end) pour AubenConnect.
 */
export function startAubenWeeklyAutoPoster() {
  if (process.env.AUBEN_WEEKLY_AUTO_POST === 'false') {
    console.log('ℹ️ [Auben Weekly] Auto-publication désactivée via AUBEN_WEEKLY_AUTO_POST=false');
    return;
  }

  if (autoWeeklyTimer) {
    clearInterval(autoWeeklyTimer);
  }

  const checkAndPublish = async () => {
    try {
      const { dayOfWeek, hour } = getBurkinaDateInfo();
      if (dayOfWeek < 1 || dayOfWeek > 5 || hour < 8) {
        return;
      }
      const mondayApproval =
        dayOfWeek === 1 && process.env.AUBEN_MONDAY_REQUIRE_APPROVAL === 'true';
      const result = await generateWeeklyAutoPost({
        dayOfWeek,
        mode: mondayApproval ? 'approval' : 'auto',
      });
      if (!result.skipped) {
        console.log(
          `✅ [Auben Weekly] Post automatique généré (${WEEKLY_SLOTS[dayOfWeek as WeeklySlotDay].dayLabel}) : ${result.post?.titre}`
        );
      }
    } catch (err: any) {
      console.error('[Auben Weekly] Erreur auto-publication:', err.message);
    }
  };

  setTimeout(checkAndPublish, 60 * 1000);
  autoWeeklyTimer = setInterval(checkAndPublish, 60 * 60 * 1000);
  console.log('✅ [Auben Weekly] Scheduler Lundi–Vendredi actif (08h00 Africa/Ouagadougou)');
}
