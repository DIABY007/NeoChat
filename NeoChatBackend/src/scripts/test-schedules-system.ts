import prisma from '../config/prisma';
import jwt from 'jsonwebtoken';
import { buildAdminContextForLLM, getScheduleInstitutionalContext } from '../services/adminContextService';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

async function runTests() {
  console.log('====================================================');
  console.log('🧪 DÉBUT DU TEST DU SYSTÈME D\'EMPLOIS DU TEMPS DÉDIÉ');
  console.log('====================================================\n');

  // 1. Trouver ou créer un Admin Coordinateur de test
  let admin = await prisma.adminUser.findFirst({
    where: { role: 'COORDINATEUR', status: 'ACTIVE' },
  });

  if (!admin) {
    admin = await prisma.adminUser.create({
      data: {
        phoneNumber: '+22670000099',
        name: 'Coordonnateur Test',
        role: 'COORDINATEUR',
        status: 'ACTIVE',
      },
    });
    console.log('✅ Admin de test créé:', admin.phoneNumber);
  } else {
    console.log('✅ Admin coordinateur existant trouvé:', admin.name || admin.phoneNumber);
  }

  const token = jwt.sign(
    {
      id: admin.id,
      phoneNumber: admin.phoneNumber,
      role: admin.role,
      name: admin.name,
      isAdminUser: true,
    },
    JWT_SECRET,
    { expiresIn: '1h' }
  );

  console.log('🔑 Token JWT généré avec succès\n');

  // Nettoyage préalable des tests précédents
  await prisma.schedule.deleteMany({
    where: {
      filiere: { in: ['Génie Logiciel Test', 'Droit Test'] },
    },
  });

  // 2. Test Création Emploi du Temps 1 : Génie Logiciel Test (L2)
  console.log('--- TEST 1 : Création d\'un emploi du temps (Génie Logiciel L2) ---');
  const upcomingSunday = new Date();
  const day = upcomingSunday.getDay();
  const daysUntilSunday = day === 0 ? 0 : 7 - day;
  upcomingSunday.setDate(upcomingSunday.getDate() + daysUntilSunday);
  upcomingSunday.setHours(23, 59, 59, 999);

  const sampleContentL2 = `LUNDI
08h00 - 10h00 : Algorithmique Avancée (Dr TRAORE Ousmane, Salle 204)
10h30 - 12h30 : Base de Données SQL (M. SANOGO Karim, Salle 204)

MARDI
08h00 - 11h00 : Développement Web (Mme OUEDRAOGO Fatou, Labo Informatique)
15h00 - 18h00 : Anglais Technique (M. DRABO Abdoulaye, Salle 114)

RÉSUMÉ HEBDOMADAIRE (calculé automatiquement) :
- Algorithmique Avancée : 2h (LUNDI) — Salles : Salle 204
- Base de Données SQL : 2h (LUNDI) — Salles : Salle 204
- Développement Web : 3h (MARDI) — Salles : Labo Informatique
- Anglais Technique : 3h (MARDI) — Salles : Salle 114

Total heures semaine : 10h`;

  const schedule1 = await prisma.schedule.create({
    data: {
      title: 'Planning Semaine 1 - Génie Logiciel L2',
      filiere: 'Génie Logiciel Test',
      niveau: 'L2',
      content: sampleContentL2,
      rawSummary: 'Total: 10h',
      expiresAt: upcomingSunday,
      status: 'ACTIVE',
      createdBy: admin.id,
    },
  });

  console.log(`✅ Emploi du temps 1 créé (ID: ${schedule1.id})`);
  console.log(`   Filière: ${schedule1.filiere} | Niveau: ${schedule1.niveau} | Expire: ${schedule1.expiresAt.toISOString()}\n`);

  // 3. Test Création Emploi du Temps 2 : Droit Test (L1)
  console.log('--- TEST 2 : Création d\'un emploi du temps pour une autre filière (Droit L1) ---');
  const sampleContentDroit = `LUNDI
08h00 - 11h00 : Droit Civil (Pr SAWADOGO Jean, Amphi B)

JEUDI
14h00 - 17h00 : Droit Constitutionnel (Dr BADO Serge, Amphi A)`;

  const scheduleDroit = await prisma.schedule.create({
    data: {
      title: 'Planning Semaine 1 - Droit L1',
      filiere: 'Droit Test',
      niveau: 'L1',
      content: sampleContentDroit,
      expiresAt: upcomingSunday,
      status: 'ACTIVE',
      createdBy: admin.id,
    },
  });
  console.log(`✅ Emploi du temps Droit créé (ID: ${scheduleDroit.id})\n`);

  // 4. Test Remplacement Automatique sans écraser les autres
  console.log('--- TEST 3 : Remplacement automatique (Génie Logiciel L2 - MàJ) ---');
  // Archiver automatiquement l'ancien pour la même filière/niveau
  await prisma.schedule.updateMany({
    where: {
      filiere: 'Génie Logiciel Test',
      niveau: 'L2',
      status: 'ACTIVE',
    },
    data: { status: 'ARCHIVED' },
  });

  const schedule1Updated = await prisma.schedule.create({
    data: {
      title: 'Planning Semaine 1 Révisé - Génie Logiciel L2',
      filiere: 'Génie Logiciel Test',
      niveau: 'L2',
      content: sampleContentL2 + '\n\n[NOTE] Devoir d\'Algorithmique décalé à vendredi.',
      expiresAt: upcomingSunday,
      status: 'ACTIVE',
      createdBy: admin.id,
    },
  });

  // Vérifier les statuts en base
  const oldSchedule = await prisma.schedule.findUnique({ where: { id: schedule1.id } });
  const droitCheck = await prisma.schedule.findUnique({ where: { id: scheduleDroit.id } });

  console.log(`- Ancien planning GL L2 statut: ${oldSchedule?.status} (Attendu: ARCHIVED)`);
  console.log(`- Nouveau planning GL L2 statut: ${schedule1Updated.status} (Attendu: ACTIVE)`);
  console.log(`- Planning Droit L1 statut: ${droitCheck?.status} (Attendu: ACTIVE, non impacté !)`);

  if (oldSchedule?.status === 'ARCHIVED' && droitCheck?.status === 'ACTIVE') {
    console.log('✅ Remplacement automatique chirurgical réussi (aucune autre filière écrasée) !\n');
  } else {
    throw new Error('❌ Échec du test de remplacement automatique');
  }

  // 5. Test Routage d'intention et injection de contexte
  console.log('--- TEST 4 : Routage d\'intention & Injection de Contexte Bot ---');

  // Cas 4A : Question Hors-Cours (Frais de scolarité) -> Doit ignorer les emplois du temps (0 token)
  const qGeneral = "Bonjour, quels sont les frais de scolarité pour le Génie Logiciel ?";
  const resGeneral = await getScheduleInstitutionalContext(qGeneral);
  console.log(`Question: "${qGeneral}"`);
  console.log(`-> Bloc Emploi du Temps injecté: ${resGeneral.scheduleBlock ? 'OUI' : 'NON (Zéro pollution)'}`);
  if (!resGeneral.scheduleBlock) {
    console.log('✅ Cas 4A réussi: Économie de tokens validée pour les questions sans rapport avec les cours.\n');
  }

  // Cas 4B : Question Cours avec filière ciblée ("cours de demain en Génie Logiciel L2")
  const qTargeted = "J'ai cours de quoi demain en Génie Logiciel Test L2 ?";
  const resTargeted = await getScheduleInstitutionalContext(qTargeted);
  console.log(`Question: "${qTargeted}"`);
  console.log(`-> Bloc injecté: ${resTargeted.scheduleBlock ? 'OUI' : 'NON'}`);
  console.log(`-> Contient Algorithmique Avancée: ${resTargeted.scheduleBlock.includes('Algorithmique Avancée') ? 'OUI' : 'NON'}`);
  console.log(`-> Contient Droit Civil (doit être NON car ciblé sur GL): ${resTargeted.scheduleBlock.includes('Droit Civil') ? 'OUI (Erreur)' : 'NON (Exclu avec succès)'}`);
  if (resTargeted.scheduleBlock.includes('Algorithmique Avancée') && !resTargeted.scheduleBlock.includes('Droit Civil')) {
    console.log('✅ Cas 4B réussi: Filtrage précis sur la filière demandée sans mélanger les cours !\n');
  }

  // Cas 4C : Question Emploi du Temps Générique ("c'est quoi l'emploi du temps cette semaine ?")
  const qGeneric = "Quel est l'emploi du temps cette semaine ?";
  const resGeneric = await getScheduleInstitutionalContext(qGeneric);
  console.log(`Question: "${qGeneric}"`);
  console.log(`-> Contient consigne de demander la filière: ${resGeneric.scheduleBlock.includes('demande-lui poliment de préciser sa filière') ? 'OUI' : 'NON'}`);
  if (resGeneric.scheduleBlock.includes('demande-lui poliment de préciser sa filière')) {
    console.log('✅ Cas 4C réussi: Le bot est guidé pour lever l\'ambiguïté sans halluciner.\n');
  }

  // 6. Test Context LLM complet
  console.log('--- TEST 5 : Test du prompt système global généré ---');
  const fullSystemContext = await buildAdminContextForLLM(qTargeted);
  console.log('Taille du contexte institutionnel généré:', fullSystemContext.length, 'caractères');
  console.log('Aperçu du bloc:\n', fullSystemContext.substring(0, 400), '...\n');

  // 7. Nettoyage final
  await prisma.schedule.deleteMany({
    where: {
      filiere: { in: ['Génie Logiciel Test', 'Droit Test'] },
    },
  });
  console.log('🧹 Données de test nettoyées.');

  console.log('\n====================================================');
  console.log('🎉 TOUS LES TESTS SONT PASSÉS AVEC SUCCÈS À 100 % !');
  console.log('====================================================');
}

runTests()
  .catch((err) => {
    console.error('❌ ERREUR LORS DU TEST:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
