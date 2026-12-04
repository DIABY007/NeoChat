import prisma from '../config/prisma';
import { configureWebhook } from './evolutionInstanceService';
import { SystemMessagesService } from './systemMessagesService';
import axios from 'axios';

const EVOLUTION_API_URL = process.env.EVOLUTION_API_URL || 'http://localhost:8080';
const EVOLUTION_API_KEY = process.env.EVOLUTION_API_KEY || '';
const SYSTEM_INSTANCE = process.env.EVOLUTION_SYSTEM_INSTANCE || 'NeoChat_System';
const DISCONNECT_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const lastDisconnectAlerts = new Map<string, number>();

/**
 * Vérifie que la socket Baileys répond réellement (détecte les sockets zombies "Connection Closed").
 */
async function probeLiveSocket(instanceName: string, probePhone?: string): Promise<boolean> {
  const cleanedProbe = (probePhone || '').replace(/[^0-9]/g, '');
  if (cleanedProbe.length < 6) {
    return true;
  }

  try {
    await axios.post(
      `${EVOLUTION_API_URL}/chat/whatsappNumbers/${instanceName}`,
      { numbers: [cleanedProbe] },
      {
        headers: {
          'apikey': EVOLUTION_API_KEY,
          'Content-Type': 'application/json',
        },
        timeout: 8000,
      }
    );
    return true;
  } catch (error: any) {
    const status = error.response?.status;
    const errMsg = String(
      error.response?.data?.response?.message ||
      error.response?.data?.message ||
      error.message ||
      ''
    );

    // Rate-limit WhatsApp (429) indique un socket actif : éviter un faux positif de déconnexion
    if (status === 429 || /rate-overlimit/i.test(errMsg)) {
      console.warn(`[Restore/Sync] Rate-limit lors de la sonde ${instanceName}, socket conservé ouvert`);
      return true;
    }

    if (
      status === 500 ||
      status === 404 ||
      error.code === 'ECONNABORTED' ||
      /connection closed|not connected/i.test(errMsg)
    ) {
      console.error(
        `[Restore/Sync] ⚠️ Socket Baileys fermé (Connection Closed) pour ${instanceName} malgré state=open (${status || error.code}: ${errMsg})`
      );
      return false;
    }

    console.warn(`[Restore/Sync] Sonde ${instanceName} non concluante (${errMsg}), état conservé`);
    return true;
  }
}

/**
 * Vérifie l'état de connexion d'une instance sur Evolution API, avec sonde socket optionnelle.
 */
export async function checkInstanceConnection(instanceName: string, probePhone?: string): Promise<string> {
  try {
    const response = await axios.get(
      `${EVOLUTION_API_URL}/instance/connectionState/${instanceName}`,
      {
        headers: {
          'apikey': EVOLUTION_API_KEY,
        },
        timeout: 8000,
      }
    );

    const state = response.data?.instance?.state || 'close';
    if (state !== 'open') {
      return state;
    }

    if (probePhone) {
      const socketAlive = await probeLiveSocket(instanceName, probePhone);
      if (!socketAlive) {
        return 'close';
      }
    }

    return 'open';
  } catch (error: any) {
    console.error(`[Restore] Erreur vérification instance ${instanceName}:`, error.message);
    return 'close';
  }
}

/**
 * Synchronise le statut DB des instances avec Evolution API et alerte en cas de socket zombie.
 */
export async function syncInstancesWithEvolution(sourceLabel = '[Sync]'): Promise<number> {
  const instances = await prisma.instance.findMany({
    where: {
      status: {
        in: ['CONNECTED', 'CONNECTING'],
      },
    },
    select: {
      id: true,
      instanceName: true,
      status: true,
      adminPhone: true,
      user: {
        select: {
          phone: true,
        },
      },
    },
  });

  let syncedCount = 0;

  for (const instance of instances) {
    const probePhone = instance.user?.phone || instance.adminPhone || undefined;
    const actualState = await checkInstanceConnection(instance.instanceName, probePhone);
    const newStatus = actualState === 'open' ? 'CONNECTED' : 'CONNECTING';

    if (instance.status !== newStatus) {
      console.log(`${sourceLabel} ${instance.instanceName}: ${instance.status} → ${newStatus} (Evolution: ${actualState})`);

      await prisma.instance.update({
        where: { id: instance.id },
        data: { status: newStatus },
      });
      syncedCount++;

      // Alerter une seule fois si une instance métier vient de passer en socket fermé
      if (
        instance.status === 'CONNECTED' &&
        actualState === 'close' &&
        instance.instanceName !== SYSTEM_INSTANCE
      ) {
        const now = Date.now();
        const lastAlert = lastDisconnectAlerts.get(instance.instanceName) || 0;
        const alertPhone = instance.user?.phone || instance.adminPhone;

        if (alertPhone && now - lastAlert >= DISCONNECT_ALERT_COOLDOWN_MS) {
          lastDisconnectAlerts.set(instance.instanceName, now);
          try {
            await SystemMessagesService.sendInstanceDisconnected(alertPhone, instance.instanceName);
            console.log(`${sourceLabel} 📱 Alerte de déconnexion envoyée à ${alertPhone} pour ${instance.instanceName}`);
          } catch (notifError: any) {
            console.error(`${sourceLabel} Erreur envoi alerte déconnexion ${instance.instanceName}:`, notifError.message);
          }
        }
      }
    }
  }

  return syncedCount;
}

/**
 * Restaure toutes les instances actives au démarrage du serveur
 */
export async function restoreActiveInstances(): Promise<void> {
  try {
    console.log('\n🔄 [Restore] Restauration des instances WhatsApp...');

    // Récupérer toutes les instances qui étaient connectées
    const instances = await prisma.instance.findMany({
      where: {
        status: {
          in: ['CONNECTED', 'CONNECTING']
        }
      },
      select: {
        id: true,
        instanceName: true,
        status: true,
        userId: true,
        adminPhone: true,
        user: {
          select: {
            phone: true,
          },
        },
      }
    });

    if (instances.length === 0) {
      console.log('✅ [Restore] Aucune instance à restaurer');
      return;
    }

    console.log(`📋 [Restore] ${instances.length} instance(s) trouvée(s)`);

    // Vérifier et restaurer chaque instance
    for (const instance of instances) {
      try {
        console.log(`\n🔍 [Restore] Vérification: ${instance.instanceName}`);

        // Vérifier l'état réel sur Evolution API (+ sonde socket Baileys)
        const probePhone = instance.user?.phone || instance.adminPhone || undefined;
        const actualState = await checkInstanceConnection(instance.instanceName, probePhone);
        
        console.log(`   État Evolution API: ${actualState}`);
        console.log(`   État en base: ${instance.status}`);

        if (actualState === 'open') {
          // Instance toujours connectée
          console.log(`   ✅ Instance connectée`);
          
          // Mettre à jour le statut en base
          await prisma.instance.update({
            where: { id: instance.id },
            data: { status: 'CONNECTED' }
          });

          // Reconfigurer le webhook pour être sûr
          try {
            await configureWebhook(instance.instanceName);
            console.log(`   ✅ Webhook reconfiguré`);
          } catch (webhookError: any) {
            console.error(`   ⚠️ Erreur webhook (non bloquant):`, webhookError.message);
          }

        } else {
          // Instance déconnectée
          console.log(`   ⚠️ Instance déconnectée, mise à jour du statut`);
          
          await prisma.instance.update({
            where: { id: instance.id },
            data: { status: 'CONNECTING' }
          });
        }

      } catch (error: any) {
        console.error(`   ❌ Erreur restauration ${instance.instanceName}:`, error.message);
      }
    }

    console.log('\n✅ [Restore] Restauration terminée\n');

  } catch (error: any) {
    console.error('❌ [Restore] Erreur lors de la restauration des instances:', error.message);
  }
}

/**
 * Synchronise périodiquement l'état des instances
 */
export async function startInstanceSync(): Promise<void> {
  // Synchronisation toutes les 5 minutes
  const SYNC_INTERVAL = 5 * 60 * 1000;

  setInterval(async () => {
    try {
      await syncInstancesWithEvolution('[Sync]');
    } catch (error: any) {
      console.error('[Sync] Erreur synchronisation:', error.message);
    }
  }, SYNC_INTERVAL);

  console.log('✅ [Sync] Synchronisation des instances démarrée (toutes les 5 min)');
}
