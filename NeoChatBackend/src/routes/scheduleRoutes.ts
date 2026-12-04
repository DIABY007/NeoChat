import { Router, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import OpenAI from 'openai';
import prisma from '../config/prisma';
import { authenticate, isAdmin, AuthRequest } from '../middleware/authMiddleware';
import { extractTextFromPDF, cleanText } from '../lib/pdf-utils';

const router = Router();
router.use(authenticate);
router.use(isAdmin);

// ─── Gemini Client pour Extraction Emploi du Temps ─────────
const API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.OPENROUTER_API_KEY;
const isGemini = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
const BASE_URL = process.env.GEMINI_BASE_URL || (isGemini ? 'https://generativelanguage.googleapis.com/v1beta/openai' : (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'));
const SCHEDULE_MODEL = process.env.GEMINI_SCHEDULE_MODEL || process.env.GEMINI_VISION_MODEL || 'gemini-3.8-flash';

const gemini = new OpenAI({
  apiKey: API_KEY,
  baseURL: BASE_URL,
});

/**
 * Appelle le LLM Gemini avec basculement automatique en cas de 503
 */
async function callScheduleLLM(messages: any[], maxTokens: number = 4000) {
  const model = SCHEDULE_MODEL;
  try {
    return await gemini.chat.completions.create({
      model,
      messages,
      temperature: 0.1,
      max_tokens: maxTokens,
    });
  } catch (err: any) {
    if (model !== 'gemini-3.5-flash' && (err.status === 503 || err.message?.includes('demand') || err.message?.includes('503'))) {
      console.warn(`[Schedule LLM] ⚠️ ${model} indisponible (503). Basculement sur gemini-3.5-flash...`);
      return await gemini.chat.completions.create({
        model: 'gemini-3.5-flash',
        messages,
        temperature: 0.1,
        max_tokens: maxTokens,
      });
    }
    throw err;
  }
}

// ─── Dossier d'upload pour les emplois du temps ─────────────
const uploadDir = path.join(__dirname, '../../uploads/schedules');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueName = `schedule-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, uniqueName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 Mo max
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Format non supporté (seuls JPG, PNG, WEBP et PDF sont acceptés)'));
  },
});

/**
 * Calcule la date d'expiration exacte
 */
function calculateExpiresAt(mode: string, customDate?: string): Date {
  const now = new Date();
  if (mode === '24h') {
    return new Date(now.getTime() + 24 * 60 * 60 * 1000);
  }
  if (mode === 'dimanche' || !mode) {
    // Prochain dimanche à 23h59:59.999
    const d = new Date(now);
    const day = d.getDay(); // 0 = Dimanche
    const daysUntilSunday = day === 0 ? 0 : 7 - day;
    d.setDate(d.getDate() + daysUntilSunday);
    d.setHours(23, 59, 59, 999);
    return d;
  }
  if (mode === '7j') {
    return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  }
  if (mode === '1mois' || mode === '30j') {
    const d = new Date(now);
    d.setMonth(d.getMonth() + 1);
    return d;
  }
  if (mode === 'permanent' || mode === 'semestre') {
    const d = new Date(now);
    d.setMonth(d.getMonth() + 6); // 6 mois pour un semestre
    return d;
  }
  if (mode === 'custom' && customDate) {
    const parsed = new Date(customDate);
    if (!isNaN(parsed.getTime())) return parsed;
  }
  return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
}

/**
 * Calcul programmatique du résumé horaire d'un texte d'emploi du temps
 */
function calculateScheduleSummary(text: string): string {
  const lines = text.split('\n');
  const subjects: Record<string, { totalMinutes: number; rooms: Set<string>; days: string[] }> = {};
  let currentDay = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const dayMatch = line.match(/^(LUNDI|MARDI|MERCREDI|JEUDI|VENDREDI|SAMEDI|DIMANCHE)$/i);
    if (dayMatch) {
      currentDay = dayMatch[1].toUpperCase();
      continue;
    }

    const slotMatch = line.match(/^(\d{1,2})[hH](\d{2})\s*-\s*(\d{1,2})[hH](\d{2})\s*:\s*(.+?)(?:\(.*?\))?\s*$/);
    if (!slotMatch || !currentDay) continue;

    const startH = parseInt(slotMatch[1]), startM = parseInt(slotMatch[2]);
    const endH = parseInt(slotMatch[3]), endM = parseInt(slotMatch[4]);
    const fullLabel = slotMatch[5].trim();

    const subject = fullLabel.replace(/\(.*$/, '').replace(/\[?NON SPÉCIFIÉ|Non spécifié|Non specifié\]?/i, '').trim();
    if (!subject || subject.length < 2) continue;

    const roomMatch = line.match(/Salle\s+([^,)\n]+)/i);
    const room = roomMatch ? roomMatch[1].trim() : 'Non spécifiée';

    const duration = (endH * 60 + endM) - (startH * 60 + startM);
    if (duration > 0 && duration <= 12 * 60) {
      if (!subjects[subject]) subjects[subject] = { totalMinutes: 0, rooms: new Set(), days: [] };
      subjects[subject].totalMinutes += duration;
      subjects[subject].rooms.add(room);
      if (!subjects[subject].days.includes(currentDay)) subjects[subject].days.push(currentDay);
    }
  }

  if (Object.keys(subjects).length === 0) return '';

  const lines_out: string[] = [];
  lines_out.push('');
  lines_out.push('RÉSUMÉ HEBDOMADAIRE (calculé automatiquement) :');

  let totalWeekMinutes = 0;
  for (const [subj, data] of Object.entries(subjects)) {
    const hours = (data.totalMinutes / 60).toFixed(1).replace('.', 'h');
    const rooms = [...data.rooms].join(', ');
    const days = data.days.join(', ');
    lines_out.push(`- ${subj} : ${hours} (${days}) — Salles : ${rooms}`);
    totalWeekMinutes += data.totalMinutes;
  }

  const totalHours = (totalWeekMinutes / 60).toFixed(1).replace('.', 'h');
  lines_out.push(`Total heures semaine : ${totalHours}`);
  lines_out.push('');

  return lines_out.join('\n');
}

/**
 * GET /api/admin/schedules
 * Liste tous les emplois du temps (actifs en tête)
 */
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const schedules = await prisma.schedule.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        createdByAdmin: {
          select: { id: true, name: true, phoneNumber: true, role: true },
        },
      },
    });

    const now = new Date();
    const formatted = schedules.map((s) => ({
      ...s,
      isExpired: s.expiresAt ? new Date(s.expiresAt) < now : false,
    }));

    return res.status(200).json({ success: true, data: formatted });
  } catch (error: any) {
    console.error('[Schedules] Erreur listing:', error);
    return res.status(500).json({ success: false, error: 'Erreur récupération des emplois du temps' });
  }
});

/**
 * POST /api/admin/schedules
 * Téléverse un emploi du temps (document ou photo), extrait via Gemini et stocke dans la base dédiée
 */
router.post('/', upload.single('file'), async (req: AuthRequest, res: Response) => {
  try {
    const admin = (req as any).admin;
    const { title, filiere, niveau, expirationMode, customExpiresAt, notes } = req.body;

    if (!filiere || !niveau) {
      return res.status(400).json({
        success: false,
        error: 'La filière et le niveau (L1, L2, L3...) sont obligatoires.',
      });
    }

    let extractedContent = '';
    let fileUrl: string | null = null;

    if (req.file) {
      fileUrl = `/uploads/schedules/${req.file.filename}`;
      const filePath = req.file.path;
      const fileBuffer = fs.readFileSync(filePath);

      let textFromPdf = '';
      if (req.file.mimetype === 'application/pdf') {
        try {
          const pdfData = await extractTextFromPDF(fileBuffer);
          textFromPdf = cleanText(pdfData.text);
        } catch (pdfErr: any) {
          console.warn('[Schedules] Échec extraction locale PDF:', pdfErr.message);
        }
      }

      const promptInstruction = `Tu es un assistant universitaire expert en lecture d'emplois du temps pour l'Université Aube Nouvelle (UAUBEN).
Ce document concerne la filière : "${filiere}", niveau : "${niveau}".

FIDÉLITÉ STRICTE (RÈGLE ABSOLUE - NE JAMAIS VIOLER) :
1. Chaque matière doit rester STRICTEMENT à son jour ET à son créneau horaire d'origine.
2. Ne permute, déplace ou n'ajoute AUCUN cours d'un jour ou d'un créneau à l'autre.
3. Si un créneau est vide, écris "Non spécifié". N'y mets JAMAIS un cours d'un autre créneau.
4. Utilise toujours les NOMS COMPLETS des matières, enseignants et salles (ex: "Dr OUEDRAOGO Hamidou", "Salle 131 D").

FORMAT STRICT DE PRÉSENTATION :
LUNDI
07h30 - 09h30 : Nom de la Matière (Nom Enseignant, Salle)
10h00 - 13h00 : Nom de la Matière (Nom Enseignant, Salle)
15h00 - 18h00 : Non spécifié

MARDI
...

(Une ligne vide entre chaque jour. Ecris les jours en MAJUSCULES).

À la fin :
CONTACTS :
- Coordonnateur : Nom — Tél : ...
- Chef de Département : Nom — Tél : ...

NOTES :
- Dates de la période concernée
- Devoirs ou informations importantes indiquées sur la feuille.`;

      // Déterminer s'il faut passer par l'analyse multimodale / vision
      if (textFromPdf && textFromPdf.length >= 100) {
        console.log(`[Schedules] Analyse PDF numérique (${textFromPdf.length} car.) via Gemini...`);
        const aiRes = await callScheduleLLM([
          {
            role: 'user',
            content: `${promptInstruction}\n\nVoici le contenu brut extrait du document PDF :\n${textFromPdf}`,
          },
        ]);
        extractedContent = aiRes.choices[0]?.message?.content?.trim() || '';
      } else {
        console.log(`[Schedules] Fichier visuel ou PDF scanné (${req.file.mimetype}) - Analyse Gemini Multimodal...`);
        const base64 = fileBuffer.toString('base64');
        const aiRes = await callScheduleLLM([
          {
            role: 'user',
            content: [
              { type: 'text', text: promptInstruction },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${req.file.mimetype};base64,${base64}`,
                },
              },
            ],
          },
        ]);
        extractedContent = aiRes.choices[0]?.message?.content?.trim() || '';
      }
    }

    // Si l'utilisateur a aussi ajouté des notes manuelles
    let finalContent = extractedContent;
    if (notes && notes.trim()) {
      finalContent = finalContent
        ? `${finalContent}\n\n[REMARQUES DU COORDONNATEUR] :\n${notes.trim()}`
        : notes.trim();
    }

    if (!finalContent && !req.file) {
      return res.status(400).json({
        success: false,
        error: 'Veuillez joindre un fichier (emploi du temps PDF / Photo) ou saisir les horaires dans les notes.',
      });
    }

    // Calcul du résumé programmatique
    const cleanForSummary = finalContent.replace(/\n?RÉSUMÉ[\s\S]*$/i, '').trim();
    const summary = calculateScheduleSummary(cleanForSummary);
    if (summary) {
      finalContent = `${cleanForSummary}\n\n${summary}`;
    }

    // Calcul de la date d'expiration
    const expiresAt = calculateExpiresAt(expirationMode || 'dimanche', customExpiresAt);

    // Archiver automatiquement l'ancien emploi du temps actif pour la MÊME filière et le MÊME niveau
    const archivedCount = await prisma.schedule.updateMany({
      where: {
        filiere: filiere.trim(),
        niveau: niveau.trim(),
        status: 'ACTIVE',
      },
      data: {
        status: 'ARCHIVED',
      },
    });

    if (archivedCount.count > 0) {
      console.log(`[Schedules] 🔄 ${archivedCount.count} ancien(s) emploi(s) du temps archivé(s) pour ${filiere} ${niveau}`);
    }

    // Création du nouvel emploi du temps
    const defaultTitle = `Emploi du temps - ${filiere} (${niveau})`;
    const schedule = await prisma.schedule.create({
      data: {
        title: title ? title.trim() : defaultTitle,
        filiere: filiere.trim(),
        niveau: niveau.trim(),
        content: finalContent,
        rawSummary: summary || null,
        fileUrl,
        expiresAt,
        status: 'ACTIVE',
        createdBy: admin.id,
      },
      include: {
        createdByAdmin: {
          select: { name: true, phoneNumber: true, role: true },
        },
      },
    });

    console.log(`[Schedules] ✅ Emploi du temps créé: "${schedule.title}" (${schedule.filiere} ${schedule.niveau}) par ${admin.name || admin.phoneNumber} - Expire: ${expiresAt.toISOString()}`);

    return res.status(201).json({
      success: true,
      data: schedule,
      message: `Emploi du temps ${filiere} ${niveau} enregistré et actif jusqu'au ${expiresAt.toLocaleDateString('fr-FR')}`,
    });
  } catch (error: any) {
    console.error('[Schedules] Erreur création:', error);
    return res.status(500).json({ success: false, error: error.message || 'Erreur lors de la création' });
  }
});

/**
 * DELETE /api/admin/schedules/:id
 * Archive un emploi du temps
 */
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const admin = (req as any).admin;

    const existing = await prisma.schedule.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Emploi du temps introuvable' });
    }

    await prisma.schedule.update({
      where: { id },
      data: { status: 'ARCHIVED' },
    });

    console.log(`[Schedules] 🗑️ Emploi du temps ${id} archivé par ${admin.phoneNumber}`);
    return res.status(200).json({ success: true, message: 'Emploi du temps archivé' });
  } catch (error: any) {
    console.error('[Schedules] Erreur suppression:', error);
    return res.status(500).json({ success: false, error: 'Erreur lors de la suppression' });
  }
});

export default router;
