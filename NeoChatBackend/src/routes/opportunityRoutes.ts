import { Router, Response } from 'express';
import prisma from '../config/prisma';
import { authenticate, isAdmin, AuthRequest } from '../middleware/authMiddleware';
import {
  UAUBEN_TAXONOMY,
  ALL_FILIERES,
  classifyOpportunityWithAI,
  createOpportunityRecord,
  ingestRawOpportunity,
  getActiveOpportunities,
} from '../services/opportunityService';
import {
  syncAllOpportunities,
  getLastOpportunitySyncStatus,
  OpportunitySourceId,
} from '../services/opportunityCollectorService';
import { OpportunityType, EntityStatus } from '@prisma/client';

const router = Router();

/**
 * GET /api/admin/opportunities/taxonomy
 * Retourne la taxonomie officielle des filières et départements UAUBEN
 */
router.get('/taxonomy', (_req, res: Response) => {
  return res.json({
    success: true,
    taxonomy: UAUBEN_TAXONOMY,
    filieres: ALL_FILIERES,
    departments: Object.keys(UAUBEN_TAXONOMY),
    types: Object.values(OpportunityType),
  });
});

/**
 * GET /api/admin/opportunities
 * Liste les opportunités actives et archivées avec filtres
 */
router.get('/', async (req, res: Response) => {
  try {
    const { filiere, departement, city, type, sourcePlatform, search, page, limit } = req.query;

    const result = await getActiveOpportunities({
      filiere: filiere as string,
      departement: departement as string,
      city: city as string,
      type: type as OpportunityType,
      sourcePlatform: sourcePlatform as string,
      search: search as string,
      page: page ? parseInt(page as string, 10) : 1,
      limit: limit ? parseInt(limit as string, 10) : 50,
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur récupération:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/admin/opportunities/sync/status
 * Retourne l'état et le dernier rapport de collecte multi-sources
 */
router.get('/sync/status', authenticate, isAdmin, (_req: AuthRequest, res: Response) => {
  return res.json({
    success: true,
    data: getLastOpportunitySyncStatus(),
  });
});

/**
 * POST /api/admin/opportunities/sync
 * Déclenche une collecte multi-sources (EmploisBurkina.bf, EmploiBurkina.com, OFA, Remotive, LeFaso, 2iE, etc.)
 */
router.post('/sync', authenticate, isAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { sources, maxPerSource, archiveExpired } = req.body || {};
    const report = await syncAllOpportunities({
      sources: Array.isArray(sources) ? (sources as OpportunitySourceId[]) : undefined,
      maxPerSource: typeof maxPerSource === 'number' ? maxPerSource : 4,
      archiveExpired: archiveExpired !== false,
    });

    return res.json({
      success: true,
      message: `Synchronisation terminée : ${report.totalCreated} offre(s) ajoutée(s), ${report.totalDuplicates} doublon(s) ignoré(s)`,
      data: report,
    });
  } catch (error: any) {
    const status = error.message?.includes('déjà en cours') ? 409 : 500;
    return res.status(status).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/admin/opportunities/:id
 * Récupère le détail d'une opportunité
 */
router.get('/:id', async (req, res: Response) => {
  try {
    const { id } = req.params;
    const opportunity = await prisma.opportunity.findUnique({
      where: { id },
    });

    if (!opportunity) {
      return res.status(404).json({ success: false, error: 'Opportunité introuvable' });
    }

    return res.json({ success: true, data: opportunity });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// ─── Routes Protégées (Admin / Coordonnateur) ──────────────
router.use(authenticate);
router.use(isAdmin);

/**
 * POST /api/admin/opportunities/parse
 * Teste la classification IA sur un texte brut d'offre sans l'enregistrer
 */
router.post('/parse', async (req: AuthRequest, res: Response) => {
  try {
    const { rawText } = req.body;
    if (!rawText || typeof rawText !== 'string' || rawText.trim().length < 10) {
      return res.status(400).json({
        success: false,
        error: 'Texte brut requis (minimum 10 caractères)',
      });
    }

    const result = await classifyOpportunityWithAI(rawText);
    return res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur /parse:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/admin/opportunities/ingest
 * Ingestion automatique d'un texte brut (ou liste) avec classification + anti-scam et sauvegarde
 */
router.post('/ingest', async (req: AuthRequest, res: Response) => {
  try {
    const { rawText, sourcePlatform, sourceUrl, items } = req.body;

    // Ingestion par lot si "items" est fourni
    if (Array.isArray(items) && items.length > 0) {
      const results = [];
      for (const item of items) {
        try {
          const text = typeof item === 'string' ? item : item.rawText;
          const platform = (typeof item === 'object' && item.sourcePlatform) || sourcePlatform || 'AUTRE';
          const url = (typeof item === 'object' && item.sourceUrl) || sourceUrl;
          const resItem = await ingestRawOpportunity(text, platform, url);
          results.push(resItem);
        } catch (itemErr: any) {
          results.push({ success: false, error: itemErr.message });
        }
      }
      return res.json({ success: true, count: results.length, data: results });
    }

    if (!rawText || typeof rawText !== 'string' || rawText.trim().length < 10) {
      return res.status(400).json({
        success: false,
        error: 'Champ rawText requis (minimum 10 caractères)',
      });
    }

    const result = await ingestRawOpportunity(rawText, sourcePlatform || 'AUTRE', sourceUrl);

    if (!result.success) {
      return res.status(result.isDuplicate ? 409 : 422).json({
        success: false,
        isDuplicate: Boolean(result.isDuplicate),
        existingId: result.existingId,
        rejectionReason: result.rejectionReason,
        classified: result.classified,
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Opportunité vérifiée et enregistrée avec succès',
      data: result.opportunity,
      classified: result.classified,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur /ingest:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/admin/opportunities
 * Création manuelle d'une opportunité
 */
router.post('/', async (req: AuthRequest, res: Response) => {
  try {
    const {
      title,
      company,
      filiere,
      departement,
      niveau,
      city,
      type,
      description,
      requirements,
      howToApply,
      sourceUrl,
      sourcePlatform,
      deadline,
      expiresAt,
    } = req.body;

    if (!title || !company || !filiere || !description || !howToApply) {
      return res.status(400).json({
        success: false,
        error: 'Champs requis manquants (title, company, filiere, description, howToApply)',
      });
    }

    const created = await createOpportunityRecord({
      title,
      company,
      filiere,
      departement,
      niveau,
      city,
      type,
      description,
      requirements,
      howToApply,
      sourceUrl,
      sourcePlatform,
      deadline,
      expiresAt,
    });

    return res.status(201).json({
      success: true,
      message: 'Opportunité créée avec succès',
      data: created,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur création:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/admin/opportunities/:id
 * Modification d'une opportunité
 */
router.put('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const updateData: any = { ...req.body };

    delete updateData.id;
    delete updateData.createdAt;

    if (updateData.deadline) {
      updateData.deadline = new Date(updateData.deadline);
    }
    if (updateData.expiresAt) {
      updateData.expiresAt = new Date(updateData.expiresAt);
    }

    const updated = await prisma.opportunity.update({
      where: { id },
      data: updateData,
    });

    return res.json({
      success: true,
      message: 'Opportunité mise à jour',
      data: updated,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur mise à jour:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * DELETE /api/admin/opportunities/:id
 * Archivage / suppression d'une opportunité
 */
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { hardDelete } = req.query;

    if (hardDelete === 'true') {
      await prisma.opportunity.delete({ where: { id } });
      return res.json({ success: true, message: 'Opportunité supprimée définitivement' });
    }

    const archived = await prisma.opportunity.update({
      where: { id },
      data: { status: EntityStatus.ARCHIVED },
    });

    return res.json({
      success: true,
      message: 'Opportunité archivée avec succès',
      data: archived,
    });
  } catch (error: any) {
    console.error('[Opportunity API] Erreur suppression:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
