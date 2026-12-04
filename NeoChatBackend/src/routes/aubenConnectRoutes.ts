import { Router, Request, Response, NextFunction } from 'express';
import {
  addCommunityComment,
  askAssistantForAubenConnect,
  deleteCommunityPost,
  deleteWeeklyPost,
  generateWeeklyAutoPost,
  getAubenBridgeStatus,
  getAubenFeedSyncData,
  listCommunityComments,
  listWeeklyPosts,
  moderateAubenContent,
  patchCommunityPost,
  updateWeeklyPostStatus,
  upsertCommunityPost,
} from '../services/aubenConnectService';

const router = Router();

/**
 * Authentifie les appels serveur-à-serveur provenant d'AubenConnect via un secret partagé.
 */
function verifyAubenBridge(req: Request, res: Response, next: NextFunction) {
  const expectedSecret = process.env.AUBEN_BRIDGE_SECRET || process.env.CRON_SECRET;
  if (!expectedSecret) {
    return res.status(500).json({
      success: false,
      error: 'AUBEN_BRIDGE_SECRET ou CRON_SECRET non configuré côté serveur',
    });
  }

  const provided =
    (req.headers['x-auben-secret'] as string) ||
    (req.headers['x-cron-secret'] as string) ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : '');

  if (provided !== expectedSecret) {
    return res.status(401).json({
      success: false,
      error: 'Accès pont AubenConnect non autorisé',
    });
  }

  next();
}

router.use(verifyAubenBridge);

router.get('/status', async (_req: Request, res: Response) => {
  try {
    const status = await getAubenBridgeStatus();
    return res.json({ success: true, data: status });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /status:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/feed-sync', async (_req: Request, res: Response) => {
  try {
    const data = await getAubenFeedSyncData();
    return res.json({ success: true, data });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /feed-sync:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/posts', async (req: Request, res: Response) => {
  try {
    const { post } = req.body || {};
    if (!post || !post.id || !post.titre) {
      return res.status(400).json({ success: false, error: 'Post invalide' });
    }
    await upsertCommunityPost(post);
    return res.status(201).json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur POST /posts:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.patch('/posts/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { is_pinned, upvotes_count } = req.body || {};
    await patchCommunityPost(id, { is_pinned, upvotes_count });
    return res.json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur PATCH /posts/:id:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/posts/:id', async (req: Request, res: Response) => {
  try {
    await deleteCommunityPost(req.params.id);
    return res.json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur DELETE /posts/:id:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/posts/:id/comments', async (req: Request, res: Response) => {
  try {
    const comments = await listCommunityComments(req.params.id);
    return res.json({ success: true, data: comments });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur GET /posts/:id/comments:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/posts/:id/comments', async (req: Request, res: Response) => {
  try {
    const { comment } = req.body || {};
    if (!comment || !comment.id || !comment.contenu) {
      return res.status(400).json({ success: false, error: 'Commentaire invalide' });
    }
    await addCommunityComment({
      id: comment.id,
      post_id: req.params.id,
      user_id: comment.user_id || 'anonymous',
      author: comment.author || {},
      contenu: comment.contenu,
    });
    return res.status(201).json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur POST /posts/:id/comments:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/ask-assistant', async (req: Request, res: Response) => {
  try {
    const { postId, question, title, filiere, niveau } = req.body || {};
    if (!question || typeof question !== 'string' || question.trim().length < 4) {
      return res.status(400).json({ success: false, error: 'Question trop courte' });
    }
    const result = await askAssistantForAubenConnect({
      postId,
      question,
      title,
      filiere,
      niveau,
    });
    return res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /ask-assistant:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/moderate', async (req: Request, res: Response) => {
  try {
    const { text, mode } = req.body || {};
    if (!text || typeof text !== 'string') {
      return res.status(400).json({ success: false, error: 'Texte requis' });
    }
    const result = await moderateAubenContent({ text, mode });
    return res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /moderate:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/weekly-posts', async (req: Request, res: Response) => {
  try {
    const limit = parseInt((req.query.limit as string) || '20', 10);
    const rows = await listWeeklyPosts(limit);
    return res.json({ success: true, data: rows });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur GET /weekly-posts:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/weekly-posts/generate', async (req: Request, res: Response) => {
  try {
    const { dayOfWeek, force, mode, adminPhone } = req.body || {};
    const result = await generateWeeklyAutoPost({
      dayOfWeek: typeof dayOfWeek === 'number' ? dayOfWeek : undefined,
      force: Boolean(force),
      mode: mode === 'approval' ? 'approval' : 'auto',
      adminPhone,
    });
    return res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur POST /weekly-posts/generate:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.patch('/weekly-posts/:id', async (req: Request, res: Response) => {
  try {
    const { status, approvedBy } = req.body || {};
    if (!['PUBLISHED', 'REJECTED', 'PENDING_APPROVAL'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Statut invalide' });
    }
    const updated = await updateWeeklyPostStatus(req.params.id, status, approvedBy);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Post hebdo introuvable' });
    }
    return res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur PATCH /weekly-posts/:id:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/weekly-posts/:id', async (req: Request, res: Response) => {
  try {
    await deleteWeeklyPost(req.params.id);
    return res.json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur DELETE /weekly-posts/:id:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
