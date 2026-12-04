import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import {
  addCommunityComment,
  askAssistantForAubenConnect,
  deleteCommunityPost,
  deleteWeeklyPost,
  generateWeeklyAutoPost,
  getAubenBridgeStatus,
  getAubenFeedSyncData,
  getAubenUserById,
  listAubenUsers,
  listCommunityComments,
  listWeeklyPosts,
  moderateAubenContent,
  patchCommunityPost,
  resolveAubenMediaPath,
  saveAubenMediaBuffer,
  seedInitialAubenData,
  storeAubenOtp,
  updateAubenUserRole,
  updateWeeklyPostStatus,
  upsertCommunityPost,
  verifyAubenOtpAndUpsertUser,
} from '../services/aubenConnectService';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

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

router.post('/seed-initial', async (req: Request, res: Response) => {
  try {
    const { users, posts } = req.body || {};
    await seedInitialAubenData({ users, posts });
    return res.json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /seed-initial:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/users', async (_req: Request, res: Response) => {
  try {
    const users = await listAubenUsers();
    return res.json({ success: true, data: users });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur GET /users:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/users/:id', async (req: Request, res: Response) => {
  try {
    const user = await getAubenUserById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable' });
    }
    return res.json({ success: true, data: user });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur GET /users/:id:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.patch('/users/:id/role', async (req: Request, res: Response) => {
  try {
    const { role } = req.body || {};
    if (!['etudiant', 'bge', 'admin'].includes(role)) {
      return res.status(400).json({ success: false, error: 'Rôle invalide' });
    }
    const updated = await updateAubenUserRole(req.params.id, role);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Utilisateur introuvable' });
    }
    return res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur PATCH /users/:id/role:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auth/store-otp', async (req: Request, res: Response) => {
  try {
    const { telephone, otpCode } = req.body || {};
    if (!telephone || !otpCode) {
      return res.status(400).json({ success: false, error: 'Paramètres OTP requis' });
    }
    await storeAubenOtp(telephone, otpCode);
    return res.json({ success: true });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /auth/store-otp:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auth/verify-otp', async (req: Request, res: Response) => {
  try {
    const { telephone, otpCode, nomComplet, filiere, classe } = req.body || {};
    const result = await verifyAubenOtpAndUpsertUser({
      telephone,
      otpCode,
      nomComplet,
      filiere,
      classe,
    });
    if (!result.ok) {
      return res.status(401).json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: result.user });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /auth/verify-otp:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/upload', upload.single('file'), async (req: Request, res: Response) => {
  try {
    let buffer: Buffer | null = null;
    let mimeType = 'image/webp';
    let originalName = 'document.webp';

    if (req.file) {
      buffer = req.file.buffer;
      mimeType = req.file.mimetype;
      originalName = req.file.originalname;
    } else if (typeof req.body?.dataUrl === 'string') {
      const match = req.body.dataUrl.match(/^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ success: false, error: 'Format dataUrl invalide' });
      }
      mimeType = match[1];
      buffer = Buffer.from(match[2], 'base64');
      originalName = req.body.fileName || originalName;
    }

    const allowed = ['image/webp', 'image/png', 'image/jpeg', 'application/pdf'];
    if (!buffer || !allowed.includes(mimeType)) {
      return res.status(400).json({
        success: false,
        error: 'Fichier invalide (WEBP, PNG, JPG ou PDF uniquement)',
      });
    }
    if (buffer.length > 5 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: 'Fichier trop volumineux (> 5 Mo)' });
    }

    const saved = saveAubenMediaBuffer({ buffer, mimeType, originalName });
    return res.status(201).json({
      success: true,
      data: {
        filename: saved.filename,
        sizeKb: saved.sizeKb,
        mimeType,
      },
    });
  } catch (error: any) {
    console.error('[AubenBridge] Erreur /upload:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/media/:filename', (req: Request, res: Response) => {
  const filePath = resolveAubenMediaPath(req.params.filename);
  if (!filePath) {
    return res.status(404).json({ success: false, error: 'Fichier introuvable' });
  }
  const ext = path.extname(filePath).toLowerCase();
  const typeMap: Record<string, string> = {
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.pdf': 'application/pdf',
  };
  res.setHeader('Content-Type', typeMap[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(filePath);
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
