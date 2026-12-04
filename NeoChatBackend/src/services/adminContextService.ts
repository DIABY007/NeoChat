import prisma from '../config/prisma';
import { getOpportunityInstitutionalContext } from './opportunityService';

/**
 * Récupère les annonces express et événements BGE actifs pour le LLM.
 * Gère automatiquement l'expiration et la distinction BGE / Administration.
 */
export async function getAdminInstitutionalContext(): Promise<{
  contextBlock: string;
  hasAnnonces: boolean;
}> {
  const now = new Date();
  const annonces = await prisma.annonceExpress.findMany({
    where: {
      status: 'ACTIVE',
      OR: [
        { expiresAt: { gt: now } },
        { expiresAt: null }, // Permanent
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      type: true,
      message: true,
      createdAt: true,
      expiresAt: true,
      createdByAdmin: {
        select: { name: true, role: true },
      },
    },
  });

  if (annonces.length === 0) {
    return { contextBlock: '', hasAnnonces: false };
  }

  const contextBlock = [
    '=== 📢 ANNONCES ET VIE ÉTUDIANTE (BGE & ADMINISTRATION) ===',
    '',
    '[CONSIGNE DE SOURCE] :',
    '- Les annonces marquées [BGE] proviennent du Bureau Général des Étudiants (soirées, galas, tournois sportifs, vie de campus, rappels aux délégués). Lorsque tu réponds sur un de ces sujets, précise poliment : "D\'après le BGE..." ou "Selon l\'annonce du BGE...".',
    '- Les annonces marquées [ADMINISTRATION] proviennent de la direction et ont une autorité institutionnelle stricte.',
    '- Ces annonces sont en cours de validité. Ne réponds jamais sur un événement passé.',
    '',
    ...annonces.map((a) => {
      const date = new Date(a.createdAt).toLocaleDateString('fr-FR');
      const isBGE = a.createdByAdmin?.role === 'BGE';
      const roleLabel = isBGE ? 'BGE' : 'ADMINISTRATION';
      const author = a.createdByAdmin?.name ? `${a.createdByAdmin.name} (${roleLabel})` : roleLabel;
      const typeLabel = a.type === 'EVENEMENT' ? '🎉 ÉVÉNEMENT' : '📢 ANNONCE';
      const title = a.title ? ` : ${a.title}` : '';
      const expirationNote = a.expiresAt
        ? ` (Valable jusqu'au ${new Date(a.expiresAt).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})`
        : ' (Permanent)';

      return `[${roleLabel}] ${typeLabel}${title} [${date} — ${author}]${expirationNote} :\n${a.message}`;
    }),
    '',
    '---',
    '',
  ].join('\n');

  return { contextBlock, hasAnnonces: true };
}

/**
 * Récupère intelligemment les emplois du temps actifs depuis la base dédiée
 * lorsque la question de l'étudiant concerne les cours, horaires, salles ou plannings.
 */
export async function getScheduleInstitutionalContext(
  messageText?: string,
  conversationHistory: Array<{ role: string; content: string }> = []
): Promise<{ scheduleBlock: string; hasSchedules: boolean }> {
  // Concaténer le message actuel avec les derniers messages de l'historique pour détecter le contexte
  const recentHistoryText = conversationHistory.slice(-3).map((m) => m.content).join(' ');
  const fullQuery = `${messageText || ''} ${recentHistoryText}`.toLowerCase();

  const scheduleIntentRegex = /\b(emploi|temps|planning|cours|horaire|horaires|matiere|matieres|matière|matières|salle|salles|prof|profs|professeur|professeurs|enseignant|enseignants|classe|classes|programme|devoir|devoirs|examen|examens|rattrapage|rattrapages|lundi|mardi|mercredi|jeudi|vendredi|samedi|demain|aujourd'hui|matin|soir)\b/i;
  const isScheduleQuery = scheduleIntentRegex.test(fullQuery);

  const now = new Date();
  const activeSchedules = await prisma.schedule.findMany({
    where: {
      status: 'ACTIVE',
      expiresAt: { gt: now },
    },
    orderBy: [{ filiere: 'asc' }, { niveau: 'asc' }, { createdAt: 'desc' }],
    include: {
      createdByAdmin: {
        select: { name: true, phoneNumber: true },
      },
    },
  });

  // Si l'étudiant ne pose pas de question sur les cours et qu'il n'y a pas d'ambiguïté, ne pas saturer le contexte
  if (!isScheduleQuery) {
    return { scheduleBlock: '', hasSchedules: activeSchedules.length > 0 };
  }

  // Si c'est une question sur les cours mais qu'aucun emploi du temps n'est actif
  if (activeSchedules.length === 0) {
    const emptyBlock = [
      '=== 📅 EMPLOIS DU TEMPS OFFICIELS (COORDINATION PÉDAGOGIQUE) ===',
      '',
      '[CONSIGNE ABSOLUE SUR LES COURS] :',
      'Aucun emploi du temps n\'est actuellement actif ou publié pour cette semaine dans la base.',
      'Si l\'étudiant demande son emploi du temps, ses cours, ses salles ou ses horaires, réponds poliment que le planning de la semaine n\'a pas encore été mis en ligne par le coordonnateur et invite-le à patienter ou à se renseigner auprès de son délégué de classe.',
      'Interdiction absolue d\'inventer des matières ou des horaires.',
      '',
      '---',
      '',
    ].join('\n');
    return { scheduleBlock: emptyBlock, hasSchedules: false };
  }

  // Filtrage intelligent : si l'étudiant mentionne une filière ou un niveau précis
  const matchingSchedules = activeSchedules.filter((s) => {
    const filiereKey = s.filiere.toLowerCase();
    const niveauKey = s.niveau.toLowerCase();
    return fullQuery.includes(filiereKey) || fullQuery.includes(niveauKey);
  });

  // Si un ou plusieurs emplois du temps correspondent précisément, on les priorise, sinon on liste tous les actifs
  const schedulesToInject = matchingSchedules.length > 0 ? matchingSchedules : activeSchedules;

  const availableClassesSummary = activeSchedules
    .map((s) => `• ${s.filiere} (${s.niveau})`)
    .join(', ');

  const scheduleBlock = [
    '=== 📅 EMPLOIS DU TEMPS OFFICIELS (COORDINATION PÉDAGOGIQUE) ===',
    '',
    '[CONSIGNES STRICTES POUR LE BOT] :',
    '- Ces emplois du temps sont en cours de validité officielle pour l\'Université Aube Nouvelle.',
    `- Plannings actuellement disponibles en ligne : ${availableClassesSummary}`,
    '- Si l\'étudiant demande son cours ou son emploi du temps sans avoir précisé sa filière et son niveau, demande-lui poliment de préciser sa filière et son niveau parmi ceux disponibles ci-dessus.',
    '- Si la filière et le niveau sont connus, réponds de façon claire, structurée et précise en citant fidèlement les créneaux, les matières, les salles et les enseignants.',
    '- Ne déduis JAMAIS les cours d\'une filière pour une autre.',
    '',
    ...schedulesToInject.map((s) => {
      const expDate = new Date(s.expiresAt).toLocaleDateString('fr-FR', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const author = s.createdByAdmin?.name ? ` — Coordonnateur : ${s.createdByAdmin.name}` : '';
      return [
        `═════════════════════════════════════════════════════════════`,
        `[FILIÈRE : ${s.filiere} | NIVEAU : ${s.niveau}] ${s.title || 'Emploi du temps'} (Valable jusqu'au ${expDate})${author} :`,
        `═════════════════════════════════════════════════════════════`,
        s.content,
        '',
      ].join('\n');
    }),
    '---',
    '',
  ].join('\n');

  return { scheduleBlock, hasSchedules: true };
}

/**
 * Version simplifiée pour injection directe dans le prompt système du LLM.
 * Retourne uniquement le texte, prêt à être concaténé.
 */
export async function buildAdminContextForLLM(
  messageText?: string,
  conversationHistory: Array<{ role: string; content: string }> = []
): Promise<string> {
  const { contextBlock } = await getAdminInstitutionalContext();
  const { scheduleBlock } = await getScheduleInstitutionalContext(messageText, conversationHistory);
  const { opportunityBlock } = await getOpportunityInstitutionalContext(messageText, conversationHistory);

  // Date actuelle automatique
  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const tz = 'UTC';

  const dateBlock = [
    '=== 🕐 DATE ET HEURE ACTUELLES ===',
    '',
    `Date : ${dateStr}`,
    `Heure : ${timeStr} (${tz})`,
    '',
    '---',
    '',
  ].join('\n');

  const parts = [dateBlock];
  if (contextBlock) parts.push(contextBlock);
  if (scheduleBlock) parts.push(scheduleBlock);
  if (opportunityBlock) parts.push(opportunityBlock);

  return [
    '',
    '═══════════════════════════════════════════',
    'CONTEXTE INSTITUTIONNEL (Université)',
    '═══════════════════════════════════════════',
    '',
    ...parts,
    '═══════════════════════════════════════════',
  ].join('\n');
}
