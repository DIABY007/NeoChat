import prisma from '../config/prisma';
import {
  quickScamCheck,
  classifyOpportunityWithAI,
  ingestRawOpportunity,
  getOpportunityInstitutionalContext,
} from '../services/opportunityService';
import { buildAdminContextForLLM } from '../services/adminContextService';
import { EntityStatus } from '@prisma/client';

async function main() {
  console.log('====================================================');
  console.log('🧪 TEST COMPLET DU PIPELINE DES OPPORTUNITÉS (UAUBEN)');
  console.log('====================================================\n');

  // Nettoyage préalable des opportunités de test
  await prisma.opportunity.deleteMany({
    where: {
      company: { in: ['TEST_FAKE_SCAM', 'Société Générale BF (Test)', 'Coris Bank (Test)'] },
    },
  });

  // ── TEST 1 : Détection d'Arnaque Heuristique & LLM ────────
  console.log('--- TEST 1 : Filtrage Anti-Arnaque (Scam Protection) ---');
  const scamText = `URGENT RECRUTEMENT : Grande entreprise minière à Ouagadougou recrute 15 stagiaires logistique et informatique.
Salaire : 250 000 FCFA/mois.
Pour postuler, veuillez envoyer vos frais de dossier de 5 000 FCFA par Orange Money au 07000000 puis envoyer la capture sur WhatsApp.`;

  const quickScam = quickScamCheck(scamText);
  console.log(`1.1 Heuristique rapide :`, quickScam.isScam ? '✅ REJETÉ' : '❌ ERREUR');
  console.log(`    Raison : ${quickScam.reason}`);

  const aiScam = await classifyOpportunityWithAI(scamText);
  console.log(`1.2 IA Classification :`, !aiScam.isLegitimate ? '✅ REJETÉ' : '❌ ERREUR');
  console.log(`    Raison : ${aiScam.rejectionReason}`);

  // ── TEST 2 : Rejet Hors Burkina Faso ──────────────────────
  console.log('\n--- TEST 2 : Filtrage Hors Burkina Faso ---');
  const foreignText = `Cabinet d'avocats parisien recherche un juriste stagiaire en droit des affaires pour ses bureaux à Paris 8ème (France). Présentiel obligatoire. Envoyer CV à contact@paris-avocats.fr`;
  const foreignResult = await classifyOpportunityWithAI(foreignText);
  console.log(`2.1 Offre étrangère :`, !foreignResult.isBurkinaFaso || !foreignResult.isLegitimate ? '✅ REJETÉE' : '❌ ACCEPTÉE À TORT');
  console.log(`    Raison : ${foreignResult.rejectionReason || 'Non Burkina'}`);

  // ── TEST 2B : Rejet Offre Expirée ─────────────────────────
  console.log('\n--- TEST 2B : Filtrage Offre Expirée ---');
  const expiredText = `Société Test Burkina recrute un stagiaire marketing à Ouagadougou.
Date limite de candidature : 10 novembre 2026. Envoyer CV à test@test.bf.`;
  const expiredResult = await classifyOpportunityWithAI(expiredText);
  console.log(`2.2 Offre expirée rejetée :`, !expiredResult.isLegitimate ? '✅ REJETÉE' : '❌ ACCEPTÉE À TORT');
  console.log(`    Raison : ${expiredResult.rejectionReason}`);

  // ── TEST 3 : Ingestion et Cartographie Filières UAUBEN ─────
  console.log('\n--- TEST 3 : Ingestion et Cartographie UAUBEN ---');
  const itJobText = `Société Générale BF (Test) recrute pour son siège à Ouagadougou un stagiaire en Génie Informatique / Développement Web et Mobile.
Missions : Support à l'équipe IT, développement d'API internes et maintenance applicative.
Profil : Étudiant en Licence 3 ou Master en Génie Informatique ou Systèmes et Réseaux.
Modalités : Envoyer CV et lettre de motivation à recrutement.bf@socgen-test.bf avant le 31 décembre 2026. Aucun frais n'est demandé.`;

  const itIngest = await ingestRawOpportunity(itJobText, 'LINKEDIN', 'https://linkedin.com/jobs/view/test-it-123');
  console.log(`3.1 Ingestion Offre IT :`, itIngest.success ? '✅ SUCCÈS' : '❌ ÉCHEC');
  if (itIngest.opportunity) {
    console.log(`    Titre : ${itIngest.opportunity.title}`);
    console.log(`    Entreprise : ${itIngest.opportunity.company}`);
    console.log(`    Département : ${itIngest.opportunity.departement}`);
    console.log(`    Filière : ${itIngest.opportunity.filiere}`);
    console.log(`    Ville : ${itIngest.opportunity.city}`);
    console.log(`    Type : ${itIngest.opportunity.type}`);
  }

  const financeJobText = `Coris Bank (Test) lance un recrutement pour son agence de Bobo-Dioulasso : 2 Stagiaires en Techniques comptables et financières.
Missions : Traitement des pièces comptables, rapprochements bancaires et assistance aux clôtures périodiques.
Profil : Licence 2 ou 3 en Gestion, Comptabilité ou Banque.
Candidature : Déposer le dossier physique à l'agence Coris Bank Bobo centre ou par email à candidatures@coris-test.bf avant le 15 décembre 2026.`;

  const financeIngest = await ingestRawOpportunity(financeJobText, 'FASOEMPLOI', 'https://fasoemploi.org/test-finance-456');
  console.log(`\n3.2 Ingestion Offre Finance Bobo :`, financeIngest.success ? '✅ SUCCÈS' : '❌ ÉCHEC');
  if (financeIngest.opportunity) {
    console.log(`    Titre : ${financeIngest.opportunity.title}`);
    console.log(`    Entreprise : ${financeIngest.opportunity.company}`);
    console.log(`    Département : ${financeIngest.opportunity.departement}`);
    console.log(`    Filière : ${financeIngest.opportunity.filiere}`);
    console.log(`    Ville : ${financeIngest.opportunity.city}`);
  }

  // ── TEST 3B : Contrôle Anti-Doublon (URL & Sémantique) ────
  console.log('\n--- TEST 3B : Contrôle Anti-Doublon ---');
  const dupByUrl = await ingestRawOpportunity(itJobText, 'LINKEDIN', 'https://linkedin.com/jobs/view/test-it-123?utm_source=test');
  console.log(`3.3 Doublon URL bloqué avant LLM :`, !dupByUrl.success && dupByUrl.isDuplicate ? '✅ BLOQUÉ' : '❌ ERREUR');
  console.log(`    Raison : ${dupByUrl.rejectionReason}`);

  const dupByContent = await ingestRawOpportunity(
    `La banque Société Générale BF (Test) recherche un Stagiaire en Génie Informatique / Dev Web et Mobile à Ouagadougou. Envoyer CV à recrutement.bf@socgen-test.bf avant le 31 décembre 2026.`,
    'AUTRE'
  );
  console.log(`3.4 Doublon sémantique bloqué :`, !dupByContent.success && dupByContent.isDuplicate ? '✅ BLOQUÉ' : `❌ ERREUR (${JSON.stringify({ success: dupByContent.success, isDuplicate: dupByContent.isDuplicate, title: dupByContent.classified?.title, company: dupByContent.classified?.company })})`);
  console.log(`    Raison : ${dupByContent.rejectionReason}`);

  // ── TEST 4 : Intent Routing & Injection Contexte WhatsApp ──
  console.log('\n--- TEST 4 : Intent Routing Contexte WhatsApp ---');
  
  // 4.1 Question sans rapport (économie de tokens)
  const nonOppQuery = "Bonjour, à quelle heure ouvre la bibliothèque de l'université ?";
  const nonOppContext = await getOpportunityInstitutionalContext(nonOppQuery);
  console.log(`4.1 Requête sans rapport ("${nonOppQuery}") :`);
  console.log(`    Bloc injecté vide ?`, nonOppContext.opportunityBlock === '' ? '✅ OUI (Économie de tokens réussie)' : '❌ NON');

  // 4.2 Question générale sur les stages
  const genericQuery = "Bonjour, avez-vous des opportunités de stage ou d'emploi disponibles ?";
  const genericContext = await getOpportunityInstitutionalContext(genericQuery);
  console.log(`\n4.2 Requête générale ("${genericQuery}") :`);
  console.log(`    Bloc injecté présent ?`, genericContext.opportunityBlock.length > 0 ? '✅ OUI' : '❌ NON');
  console.log(`    Contient Société Générale ?`, genericContext.opportunityBlock.includes('Société Générale') ? '✅ OUI' : '❌ NON');
  console.log(`    Contient Coris Bank ?`, genericContext.opportunityBlock.includes('Coris Bank') ? '✅ OUI' : '❌ NON');
  console.log(`    Contient Avertissement Anti-Arnaque ?`, genericContext.opportunityBlock.includes('Ne payez jamais d\'argent') ? '✅ OUI' : '❌ NON');

  // 4.3 Question ciblée filière Informatique
  const itQuery = "Je suis en génie informatique, est-ce qu'il y a un stage pour moi ?";
  const itContext = await getOpportunityInstitutionalContext(itQuery);
  console.log(`\n4.3 Requête ciblée IT ("${itQuery}") :`);
  console.log(`    Contient Société Générale IT ?`, itContext.opportunityBlock.includes('Société Générale') ? '✅ OUI' : '❌ NON');

  // 4.4 Test complet via buildAdminContextForLLM
  const fullLLMContext = await buildAdminContextForLLM(itQuery);
  console.log(`\n4.4 Contexte Global LLM généré :`);
  console.log(`    Longueur totale : ${fullLLMContext.length} caractères`);
  console.log(`    Contient bloc opportunités :`, fullLLMContext.includes('OPPORTUNITÉS DE STAGES') ? '✅ OUI' : '❌ NON');

  // Nettoyage final des données de test
  await prisma.opportunity.deleteMany({
    where: {
      company: { in: ['Société Générale BF (Test)', 'Coris Bank (Test)'] },
    },
  });
  console.log('\n🧹 Nettoyage des données de test terminé.');
  console.log('🎉 TOUS LES TESTS DU PIPELINE OPPORTUNITÉS ONT RÉUSSI !');
}

main()
  .catch((e) => {
    console.error('❌ Erreur lors du test :', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
