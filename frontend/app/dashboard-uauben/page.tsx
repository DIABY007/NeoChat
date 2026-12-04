'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Sparkles,
  Calendar,
  CalendarDays,
  CalendarRange,
  CalendarPlus,
  Clock,
  Zap,
  Infinity as InfinityIcon,
  Upload,
  X,
  Loader2,
  Trash2,
  CheckCircle2,
  AlertCircle,
  FileText,
  Image as ImageIcon,
  ExternalLink,
  GraduationCap,
  Megaphone,
  ChevronDown,
  ChevronUp,
  Eye,
  BookOpen,
  Briefcase,
  Building2,
  MapPin,
  ShieldCheck,
  Search,
  Filter,
  PlusCircle,
  Send,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAdminAuthStore } from '@/store/adminStore';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface Schedule {
  id: string;
  title: string | null;
  filiere: string;
  niveau: string;
  content: string;
  rawSummary: string | null;
  fileUrl: string | null;
  expiresAt: string;
  createdAt: string;
  isExpired: boolean;
  createdByAdmin: {
    name: string | null;
    phoneNumber: string;
    role: string;
  };
}

interface Annonce {
  id: string;
  message: string;
  expiresAt: string;
  createdAt: string;
  author: string;
}

interface Opportunity {
  id: string;
  title: string;
  company: string;
  filiere: string;
  departement: string | null;
  niveau: string | null;
  city: string;
  type: 'STAGE' | 'EMPLOI' | 'ALTERNANCE' | 'CONCOURS' | 'BOURSE';
  description: string;
  requirements: string | null;
  howToApply: string;
  sourceUrl: string | null;
  sourcePlatform: string;
  deadline: string | null;
  expiresAt: string;
  createdAt: string;
}

type ExpirationOption = 'dimanche' | '7j' | '24h' | '1mois' | 'semestre' | 'custom';

const UAUBEN_TAXONOMY: Record<string, string[]> = {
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

const ALL_FILIERES = Object.values(UAUBEN_TAXONOMY).flat();
const NIVEAUX_LIST = ['L1', 'L2', 'L3', 'Master 1', 'Master 2'];

export default function DashboardUAUBEN() {
  const router = useRouter();
  const { adminToken, admin, logout } = useAdminAuthStore();

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Onglet actif : Emplois du temps | Opportunités | Annonces
  const [activeTab, setActiveTab] = useState<'schedules' | 'opportunities' | 'annonces'>('schedules');

  // Formulaire Emploi du Temps
  const [title, setTitle] = useState('');
  const [filiereSelect, setFiliereSelect] = useState('Génie informatique');
  const [filiereCustom, setFiliereCustom] = useState('');
  const [niveau, setNiveau] = useState('L1');
  const [expirationMode, setExpirationMode] = useState<ExpirationOption>('dimanche');
  const [customExpiresAt, setCustomExpiresAt] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);

  // Formulaire Annonces Express
  const [annonceMessage, setAnnonceMessage] = useState('');
  const [annonceExpiresIn, setAnnonceExpiresIn] = useState('24');
  const [loadingAnnonce, setLoadingAnnonce] = useState(false);

  // Formulaire & Filtres Opportunités
  const [oppRawText, setOppRawText] = useState('');
  const [oppSourcePlatform, setOppSourcePlatform] = useState('AUTRE');
  const [oppSourceUrl, setOppSourceUrl] = useState('');
  const [oppFilterDep, setOppFilterDep] = useState('ALL');
  const [oppFilterType, setOppFilterType] = useState('ALL');
  const [oppSearch, setOppSearch] = useState('');
  const [loadingOpp, setLoadingOpp] = useState(false);
  const [syncingOpps, setSyncingOpps] = useState(false);
  const [syncReport, setSyncReport] = useState<any>(null);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [loadingOpportunities, setLoadingOpportunities] = useState(false);

  // Données & États de chargement
  const [loading, setLoading] = useState(false);
  const [loadingSchedules, setLoadingSchedules] = useState(true);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [annonces, setAnnonces] = useState<Annonce[]>([]);
  const [expandedScheduleId, setExpandedScheduleId] = useState<string | null>(null);

  useEffect(() => {
    if (!adminToken) {
      router.push('/uauben-login');
      return;
    }
    fetchSchedules();
    fetchAnnonces();
    fetchOpportunities();
    fetchSyncStatus();
  }, [adminToken]);

  const fetchSchedules = async () => {
    if (!adminToken) return;
    setLoadingSchedules(true);
    try {
      const res = await fetch('/api/backend/admin/schedules', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        setSchedules(data.data);
      }
    } catch {
      toast.error('Erreur lors du chargement des emplois du temps');
    } finally {
      setLoadingSchedules(false);
    }
  };

  const fetchAnnonces = async () => {
    if (!adminToken) return;
    try {
      const res = await fetch('/api/backend/admin/annonces', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        setAnnonces(data.data);
      }
    } catch {
      // Ignorer
    }
  };

  const fetchOpportunities = async () => {
    if (!adminToken) return;
    setLoadingOpportunities(true);
    try {
      const res = await fetch('/api/backend/admin/opportunities?limit=100', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        setOpportunities(data.data.items || []);
      }
    } catch {
      toast.error('Erreur lors du chargement des opportunités');
    } finally {
      setLoadingOpportunities(false);
    }
  };

  const fetchSyncStatus = async () => {
    if (!adminToken) return;
    try {
      const res = await fetch('/api/backend/admin/opportunities/sync/status', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success && data.data?.lastSyncReport) {
        setSyncReport(data.data.lastSyncReport);
      }
    } catch {
      // Ignorer
    }
  };

  const handleSyncOpportunities = async () => {
    if (!adminToken || syncingOpps) return;
    setSyncingOpps(true);
    const toastId = toast.loading('Collecte multi-sources en cours (EmploisBurkina, EmploiBurkina, Bourses, Concours, Remote)...');
    try {
      const res = await fetch('/api/backend/admin/opportunities/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ maxPerSource: 4 }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Échec de la synchronisation');
      }
      setSyncReport(data.data);
      toast.success(data.message || 'Collecte terminée', { id: toastId });
      await fetchOpportunities();
    } catch (err: any) {
      toast.error(err.message || 'Erreur lors de la collecte', { id: toastId });
    } finally {
      setSyncingOpps(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;

    if (selected.size > 10 * 1024 * 1024) {
      toast.error('Fichier trop lourd (10 Mo maximum)');
      return;
    }

    setFile(selected);
    if (selected.type.startsWith('image/')) {
      const url = URL.createObjectURL(selected);
      setFilePreview(url);
    } else {
      setFilePreview(null);
    }
  };

  const handleRemoveFile = () => {
    setFile(null);
    if (filePreview) URL.revokeObjectURL(filePreview);
    setFilePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const effectiveFiliere = filiereSelect === 'Autre filière' ? filiereCustom.trim() : filiereSelect;

  const handleSubmitSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      toast.error('Veuillez joindre l\'emploi du temps (PDF ou Image)');
      return;
    }

    if (!effectiveFiliere) {
      toast.error('Veuillez préciser la filière');
      return;
    }

    setLoading(true);
    const toastId = toast.loading('Gemini analyse fidèlement l\'emploi du temps...');

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('title', title || `Emploi du temps - ${effectiveFiliere} (${niveau})`);
      formData.append('filiere', effectiveFiliere);
      formData.append('niveau', niveau);
      formData.append('expirationMode', expirationMode);
      if (expirationMode === 'custom' && customExpiresAt) {
        formData.append('customExpiresAt', customExpiresAt);
      }
      if (notes) formData.append('notes', notes);

      const res = await fetch('/api/backend/admin/schedules', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
        },
        body: formData,
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erreur lors du traitement');
      }

      toast.success(
        data.replacedCount > 0
          ? `Emploi du temps publié ! (${data.replacedCount} ancien planning archivé automatiquement)`
          : 'Emploi du temps publié avec succès !',
        { id: toastId }
      );

      // Réinitialiser le formulaire
      setTitle('');
      setNotes('');
      handleRemoveFile();
      fetchSchedules();
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || 'Erreur lors de la publication', { id: toastId });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    if (!confirm('Voulez-vous vraiment archiver cet emploi du temps ?')) return;

    try {
      const res = await fetch(`/api/backend/admin/schedules/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        toast.success('Emploi du temps archivé');
        setSchedules((prev) => prev.filter((s) => s.id !== id));
      } else {
        toast.error(data.error || 'Impossible d\'archiver');
      }
    } catch {
      toast.error('Erreur lors de la suppression');
    }
  };

  const handleCreateAnnonce = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annonceMessage.trim()) return;

    setLoadingAnnonce(true);
    try {
      const res = await fetch('/api/backend/admin/annonces', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          message: annonceMessage,
          expiresInHours: parseInt(annonceExpiresIn, 10),
        }),
      });

      const data = await res.json();
      if (data.success) {
        toast.success('Annonce express diffusée');
        setAnnonceMessage('');
        fetchAnnonces();
      } else {
        toast.error(data.error || 'Erreur de publication');
      }
    } catch {
      toast.error('Erreur');
    } finally {
      setLoadingAnnonce(false);
    }
  };

  const handleArchiveAnnonce = async (id: string) => {
    if (!confirm('Archiver cette annonce ?')) return;
    try {
      const res = await fetch(`/api/backend/admin/annonces/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        toast.success('Annonce archivée');
        setAnnonces((prev) => prev.filter((a) => a.id !== id));
      } else {
        toast.error(data.error);
      }
    } catch {
      toast.error('Erreur');
    }
  };

  const handleIngestOpportunity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oppRawText.trim() || oppRawText.trim().length < 15) {
      toast.error('Veuillez coller le texte complet de l\'offre (minimum 15 caractères)');
      return;
    }

    setLoadingOpp(true);
    const toastId = toast.loading('Analyse IA & Vérification Anti-Arnaque Burkinabè...');

    try {
      const res = await fetch('/api/backend/admin/opportunities/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          rawText: oppRawText,
          sourcePlatform: oppSourcePlatform,
          sourceUrl: oppSourceUrl || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.rejectionReason || data.error || 'Offre rejetée par les filtres de sécurité');
      }

      toast.success(`Offre vérifiée et enregistrée avec succès ! [${data.classified?.filiere}]`, { id: toastId });
      setOppRawText('');
      setOppSourceUrl('');
      fetchOpportunities();
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || 'Échec de l\'ingestion', { id: toastId });
    } finally {
      setLoadingOpp(false);
    }
  };

  const handleDeleteOpportunity = async (id: string) => {
    if (!confirm('Archiver cette offre d\'opportunité ?')) return;

    try {
      const res = await fetch(`/api/backend/admin/opportunities/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.success) {
        toast.success('Opportunité archivée');
        setOpportunities((prev) => prev.filter((o) => o.id !== id));
      } else {
        toast.error(data.error || 'Erreur lors de l\'archivage');
      }
    } catch {
      toast.error('Erreur');
    }
  };

  const handleLogout = () => {
    logout();
    router.push('/uauben-login');
  };

  const activeSchedulesCount = schedules.filter((s) => !s.isExpired).length;

  const filteredOpportunities = opportunities.filter((op) => {
    if (oppFilterDep !== 'ALL' && op.departement !== oppFilterDep) return false;
    if (oppFilterType !== 'ALL' && op.type !== oppFilterType) return false;
    if (oppSearch) {
      const s = oppSearch.toLowerCase();
      const matchTitle = op.title.toLowerCase().includes(s);
      const matchComp = op.company.toLowerCase().includes(s);
      const matchFil = op.filiere.toLowerCase().includes(s);
      const matchCity = op.city.toLowerCase().includes(s);
      if (!matchTitle && !matchComp && !matchFil && !matchCity) return false;
    }
    return true;
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-xs">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/logo-uauben.png" alt="UAUBEN" className="h-9 w-auto object-contain" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-blue-950 text-sm sm:text-base leading-tight">Portail Coordination</h1>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1">
                  <GraduationCap className="w-3 h-3 text-blue-600" />
                  Pédagogie & Insertion Pro
                </span>
              </div>
              <p className="text-xs text-slate-500">Alimentation directe de l'IA WhatsApp UAUBEN (+226 55 19 71 64)</p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-4">
            <span className="text-xs sm:text-sm text-slate-600 font-medium hidden sm:inline">
              {admin?.name || admin?.phoneNumber}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="text-xs border-slate-200 hover:border-red-200 hover:text-red-600 hover:bg-red-50"
            >
              Déconnexion
            </Button>
          </div>
        </div>
      </header>

      {/* Onglets de navigation */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('schedules')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
              activeTab === 'schedules'
                ? 'bg-blue-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-blue-900 hover:bg-slate-100'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>Emplois du Temps</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              activeTab === 'schedules' ? 'bg-blue-800 text-blue-100' : 'bg-slate-200 text-slate-700'
            }`}>
              {activeSchedulesCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('opportunities')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
              activeTab === 'opportunities'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-slate-600 hover:text-emerald-900 hover:bg-slate-100'
            }`}
          >
            <Briefcase className="w-4 h-4" />
            <span>Stages & Opportunités BF</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              activeTab === 'opportunities' ? 'bg-emerald-950 text-emerald-100' : 'bg-slate-200 text-slate-700'
            }`}>
              {opportunities.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('annonces')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
              activeTab === 'annonces'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-amber-800 hover:bg-slate-100'
            }`}
          >
            <Megaphone className="w-4 h-4" />
            <span>Annonces Express</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              activeTab === 'annonces' ? 'bg-amber-700 text-amber-100' : 'bg-slate-200 text-slate-700'
            }`}>
              {annonces.length}
            </span>
          </button>
        </div>
      </div>

      {/* Main Container */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
        {/* ========================================================= */}
        {/* ONGLET 1 : EMPLOIS DU TEMPS                              */}
        {/* ========================================================= */}
        {activeTab === 'schedules' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Formulaire de publication (Colonne gauche) */}
            <div className="lg:col-span-7">
              <Card className="border-slate-200 shadow-sm overflow-hidden bg-white">
                <CardHeader className="bg-gradient-to-r from-[#0d2347] via-[#1e3a8a] to-[#172554] text-white p-5 border-b-2 border-amber-500">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-amber-400" />
                    <CardTitle className="text-lg font-bold text-white">Publier un Emploi du Temps</CardTitle>
                  </div>
                  <CardDescription className="text-blue-100/90 text-xs mt-1">
                    Gemini structure fidèlement le document et l'injecte dans la base dédiée aux cours. Expire automatiquement à la date choisie.
                  </CardDescription>
                </CardHeader>

                <CardContent className="p-5 sm:p-6">
                  <form onSubmit={handleSubmitSchedule} className="space-y-5">
                    {/* Titre */}
                    <div>
                      <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                        Titre du planning <span className="text-slate-400 font-normal">(Optionnel)</span>
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Ex: Semaine du 20 au 25 Novembre, Cours du Semestre 1..."
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none transition-all"
                      />
                    </div>

                    {/* Filière & Niveau */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-7">
                        <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                          Filière UAUBEN <span className="text-red-500">*</span>
                        </label>
                        <select
                          value={filiereSelect}
                          onChange={(e) => setFiliereSelect(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm focus:bg-white focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                        >
                          {Object.entries(UAUBEN_TAXONOMY).map(([dep, filieres]) => (
                            <optgroup key={dep} label={dep}>
                              {filieres.map((f) => (
                                <option key={f} value={f}>
                                  {f}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                          <option value="Autre filière">Autre filière...</option>
                        </select>

                        {filiereSelect === 'Autre filière' && (
                          <input
                            type="text"
                            value={filiereCustom}
                            onChange={(e) => setFiliereCustom(e.target.value)}
                            placeholder="Nom exact de la filière..."
                            className="mt-2 w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:bg-white focus:ring-2 focus:ring-blue-600"
                            required
                          />
                        )}
                      </div>

                      <div className="sm:col-span-5">
                        <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                          Niveau <span className="text-red-500">*</span>
                        </label>
                        <div className="grid grid-cols-5 sm:grid-cols-3 gap-1.5">
                          {NIVEAUX_LIST.map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setNiveau(n)}
                              className={`py-2 px-1 text-center rounded-lg text-xs font-bold transition-all border ${
                                niveau === n
                                  ? 'bg-blue-900 border-blue-900 text-white shadow-xs'
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-blue-50'
                              }`}
                            >
                              {n}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Délai d'expiration (TTL) */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-xs font-semibold text-blue-950 uppercase tracking-wider">
                          Durée de validité
                        </label>
                        <span className="text-[11px] text-slate-500 italic">
                          Remplace l'ancien planning actif de cette filière
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {[
                          { id: 'dimanche', label: 'Dimanche 23h59 (Semaine)', icon: CalendarDays },
                          { id: '7j', label: '7 jours glissants', icon: Clock },
                          { id: '24h', label: '24 heures', icon: Zap },
                          { id: '1mois', label: '1 mois', icon: CalendarRange },
                          { id: 'semestre', label: 'Semestre (4 mois)', icon: InfinityIcon },
                          { id: 'custom', label: 'Date personnalisée', icon: CalendarPlus },
                        ].map((opt) => {
                          const Icon = opt.icon;
                          const isSelected = expirationMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setExpirationMode(opt.id as ExpirationOption)}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
                                isSelected
                                  ? 'bg-amber-500 border-amber-600 text-blue-950 shadow-xs'
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {expirationMode === 'custom' && (
                        <div className="mt-2.5">
                          <input
                            type="datetime-local"
                            value={customExpiresAt}
                            onChange={(e) => setCustomExpiresAt(e.target.value)}
                            className="px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:bg-white focus:ring-2 focus:ring-blue-600"
                            required
                          />
                        </div>
                      )}
                    </div>

                    {/* Zone de téléversement Drag & Drop */}
                    <div>
                      <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                        Document Emploi du Temps <span className="text-red-500">*</span>
                      </label>

                      {!file ? (
                        <div
                          onClick={() => fileInputRef.current?.click()}
                          className="border-2 border-dashed border-slate-300 hover:border-blue-500 bg-slate-50 hover:bg-blue-50/50 rounded-xl p-6 text-center cursor-pointer transition-all group"
                        >
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            onChange={handleFileChange}
                            className="hidden"
                          />
                          <div className="w-12 h-12 bg-blue-100 group-hover:bg-blue-200 rounded-full flex items-center justify-center mx-auto mb-3 transition-colors">
                            <Upload className="w-6 h-6 text-blue-900" />
                          </div>
                          <p className="text-xs sm:text-sm font-semibold text-slate-800">
                            Cliquez pour choisir ou glissez l'emploi du temps ici
                          </p>
                          <p className="text-[11px] text-slate-500 mt-1">
                            PDF scanné, photo nette ou capture d'écran (JPG, PNG, PDF jusqu'à 10 Mo)
                          </p>
                        </div>
                      ) : (
                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 overflow-hidden">
                            {filePreview ? (
                              <img
                                src={filePreview}
                                alt="Aperçu"
                                className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                              />
                            ) : (
                              <div className="w-12 h-12 bg-red-100 rounded-lg flex items-center justify-center shrink-0">
                                <FileText className="w-6 h-6 text-red-600" />
                              </div>
                            )}
                            <div className="overflow-hidden">
                              <p className="text-xs font-bold text-slate-900 truncate">{file.name}</p>
                              <p className="text-[11px] text-slate-500">
                                {(file.size / 1024 / 1024).toFixed(2)} Mo • {file.type || 'Document'}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={handleRemoveFile}
                            className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Consignes / Notes au Coordonnateur */}
                    <div>
                      <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                        Instructions complémentaires <span className="text-slate-400 font-normal">(Optionnel)</span>
                      </label>
                      <textarea
                        rows={2}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Ex: Le cours du vendredi 10h aura lieu en Amphi C au lieu de la salle 12..."
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:bg-white focus:ring-2 focus:ring-blue-600 outline-none transition-all resize-none"
                      />
                    </div>

                    <Button
                      type="submit"
                      disabled={loading || !file}
                      className="w-full bg-[#0d2347] hover:bg-[#153466] text-white font-semibold py-3 rounded-xl shadow-md transition-all flex items-center justify-center gap-2"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                          <span>Gemini structure l'emploi du temps...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4 text-amber-400" />
                          <span>Publier l'emploi du temps</span>
                        </>
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </div>

            {/* Liste des plannings actifs (Colonne droite) */}
            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-blue-950">Plannings Actifs</h2>
                  <p className="text-xs text-slate-500">Consultables instantanément par les étudiants</p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-900 border border-blue-200">
                  {activeSchedulesCount} en ligne
                </span>
              </div>

              {loadingSchedules ? (
                <div className="p-8 text-center bg-white rounded-xl border border-slate-200">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto mb-2" />
                  <p className="text-xs text-slate-500">Chargement des plannings...</p>
                </div>
              ) : schedules.length === 0 ? (
                <div className="p-8 text-center bg-white rounded-xl border border-dashed border-slate-200">
                  <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">Aucun planning enregistré</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Dépose un premier emploi du temps pour alimenter le bot WhatsApp des étudiants.
                  </p>
                </div>
              ) : (
                <div className="space-y-3 max-h-[calc(100vh-220px)] overflow-y-auto pr-1">
                  {schedules.map((s) => {
                    const isExpanded = expandedScheduleId === s.id;
                    return (
                      <div
                        key={s.id}
                        className={`bg-white rounded-xl p-4 border transition-all shadow-xs ${
                          s.isExpired ? 'border-slate-200 opacity-60 bg-slate-50/80' : 'border-slate-200 hover:border-blue-400'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                                {s.filiere} • {s.niveau}
                              </span>

                              {s.isExpired ? (
                                <span className="text-[10px] text-red-600 font-semibold flex items-center gap-1">
                                  <AlertCircle className="w-3 h-3" /> Expiré
                                </span>
                              ) : (
                                <span className="text-[10px] text-emerald-700 font-semibold flex items-center gap-1">
                                  <Clock className="w-3 h-3" />
                                  Expire {new Date(s.expiresAt).toLocaleDateString('fr-FR', {
                                    day: 'numeric',
                                    month: 'short',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              )}
                            </div>

                            <h3 className="font-bold text-slate-900 text-sm leading-snug truncate">
                              {s.title || `Emploi du temps ${s.filiere}`}
                            </h3>
                          </div>

                          <button
                            onClick={() => handleDeleteSchedule(s.id)}
                            className="text-slate-400 hover:text-red-500 p-1 rounded-md transition-colors shrink-0"
                            title="Archiver cet emploi du temps"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        <div className="mt-2.5">
                          {isExpanded ? (
                            <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs font-mono text-slate-800 whitespace-pre-wrap max-h-72 overflow-y-auto">
                              {s.content}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-600 line-clamp-3 leading-relaxed whitespace-pre-wrap font-sans">
                              {s.content}
                            </p>
                          )}

                          <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
                            <button
                              type="button"
                              onClick={() => setExpandedScheduleId(isExpanded ? null : s.id)}
                              className="text-blue-700 hover:text-blue-900 hover:underline inline-flex items-center gap-1 font-semibold"
                            >
                              <Eye className="w-3 h-3" />
                              {isExpanded ? 'Réduire la vue' : 'Afficher le planning complet'}
                            </button>

                            {s.fileUrl && (
                              <a
                                href={s.fileUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-slate-500 hover:text-slate-800 hover:underline inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" /> Document source
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* ONGLET 2 : STAGES & OPPORTUNITÉS                         */}
        {/* ========================================================= */}
        {activeTab === 'opportunities' && (
          <div className="space-y-6">
            {/* Bannière de Sécurité Anti-Arnaque + Sync Multi-Sources */}
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-xs sm:text-sm font-bold text-emerald-950">
                    Veille Automatisée Multi-Sources & Filtre Anti-Arnaque Burkina Faso
                  </h3>
                  <p className="text-[11px] sm:text-xs text-emerald-800">
                    Collecte automatique (EmploisBurkina.bf, EmploiBurkina.com, Bourses Africaines/Internationales, Remote, LeFaso, 2iE, Burkina24, Sidwaya) avec anti-doublon et filtrage IA Gemini.
                  </p>
                  {syncReport && (
                    <p className="text-[11px] text-emerald-700 font-medium mt-1">
                      Dernière collecte : +{syncReport.totalCreated} ajoutée(s), {syncReport.totalDuplicates} doublon(s) ignoré(s), {syncReport.archivedExpired} expirée(s) archivée(s).
                    </p>
                  )}
                </div>
              </div>

              <Button
                type="button"
                onClick={handleSyncOpportunities}
                disabled={syncingOpps}
                className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold px-4 py-2 rounded-xl shrink-0 flex items-center gap-2"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingOpps ? 'animate-spin' : ''}`} />
                <span>{syncingOpps ? 'Collecte en cours...' : 'Synchroniser les sources'}</span>
              </Button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Formulaire Ingestion IA (Colonne gauche) */}
              <div className="lg:col-span-5">
                <Card className="border-slate-200 shadow-sm overflow-hidden bg-white">
                  <CardHeader className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-900 text-white p-5">
                    <div className="flex items-center gap-2">
                      <PlusCircle className="w-5 h-5 text-emerald-300" />
                      <CardTitle className="text-lg font-bold text-white">Ajouter une Opportunité</CardTitle>
                    </div>
                    <CardDescription className="text-emerald-100 text-xs mt-1">
                      Collez une annonce brute (LinkedIn, Facebook, FasoEmploi, WhatsApp). L'IA extrait, filtre et relie à la filière UAUBEN adaptée.
                    </CardDescription>
                  </CardHeader>

                  <CardContent className="p-5">
                    <form onSubmit={handleIngestOpportunity} className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-800 uppercase tracking-wider mb-1.5">
                          Texte brut de l'annonce <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          rows={6}
                          value={oppRawText}
                          onChange={(e) => setOppRawText(e.target.value)}
                          placeholder="Collez ici l'annonce complète : poste, entreprise, missions, profil, ville, date limite, email pour postuler..."
                          className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm focus:bg-white focus:ring-2 focus:ring-emerald-600 outline-none transition-all resize-y"
                          required
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-800 uppercase tracking-wider mb-1.5">
                            Source
                          </label>
                          <select
                            value={oppSourcePlatform}
                            onChange={(e) => setOppSourcePlatform(e.target.value)}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-600"
                          >
                            <option value="EMPLOISBURKINA_BF">EmploisBurkina.bf</option>
                            <option value="EMPLOIBURKINA">EmploiBurkina.com</option>
                            <option value="OPPORTUNITIES_AFRICA">Opportunities For Africans</option>
                            <option value="SCHOLARSHIP_REGION">Scholarship Region</option>
                            <option value="REMOTIVE">Remotive (Remote)</option>
                            <option value="LEFASO">LeFaso.net</option>
                            <option value="2IE">Institut 2iE</option>
                            <option value="BURKINA24">Burkina24</option>
                            <option value="SIDWAYA">Sidwaya</option>
                            <option value="LINKEDIN">LinkedIn</option>
                            <option value="FACEBOOK">Facebook</option>
                            <option value="FASOEMPLOI">FasoEmploi</option>
                            <option value="OUAGA_JOB">OuagaJob</option>
                            <option value="AUTRE">Autre / Réseau</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-800 uppercase tracking-wider mb-1.5">
                            Lien web <span className="text-slate-400 font-normal">(Optionnel)</span>
                          </label>
                          <input
                            type="url"
                            value={oppSourceUrl}
                            onChange={(e) => setOppSourceUrl(e.target.value)}
                            placeholder="https://..."
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                        </div>
                      </div>

                      <Button
                        type="submit"
                        disabled={loadingOpp || !oppRawText.trim()}
                        className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-semibold py-2.5 rounded-xl shadow-xs transition-all flex items-center justify-center gap-2"
                      >
                        {loadingOpp ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Vérification & Extraction IA...</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-4 h-4 text-emerald-200" />
                            <span>Classifier & Enregistrer l'Offre</span>
                          </>
                        )}
                      </Button>
                    </form>
                  </CardContent>
                </Card>
              </div>

              {/* Liste et Filtres des Opportunités (Colonne droite) */}
              <div className="lg:col-span-7 space-y-4">
                {/* Barre de filtres et recherche */}
                <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-2xs space-y-3">
                  <div className="flex items-center gap-2">
                    <Search className="w-4 h-4 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={oppSearch}
                      onChange={(e) => setOppSearch(e.target.value)}
                      placeholder="Rechercher par titre, entreprise, ville ou filière..."
                      className="w-full bg-transparent text-xs sm:text-sm outline-none placeholder:text-slate-400"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex items-center gap-1 text-slate-500">
                      <Filter className="w-3 h-3" />
                      <span>Filtres :</span>
                    </div>

                    <select
                      value={oppFilterDep}
                      onChange={(e) => setOppFilterDep(e.target.value)}
                      className="px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 outline-none"
                    >
                      <option value="ALL">Tous les départements</option>
                      {Object.keys(UAUBEN_TAXONOMY).map((dep) => (
                        <option key={dep} value={dep}>
                          {dep}
                        </option>
                      ))}
                    </select>

                    <select
                      value={oppFilterType}
                      onChange={(e) => setOppFilterType(e.target.value)}
                      className="px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 outline-none"
                    >
                      <option value="ALL">Tous les types</option>
                      <option value="STAGE">Stage</option>
                      <option value="EMPLOI">Emploi</option>
                      <option value="ALTERNANCE">Alternance</option>
                      <option value="CONCOURS">Concours</option>
                      <option value="BOURSE">Bourse</option>
                    </select>
                  </div>
                </div>

                {/* Liste des cartes */}
                {loadingOpportunities ? (
                  <div className="p-8 text-center bg-white rounded-xl border border-slate-200">
                    <Loader2 className="w-6 h-6 animate-spin text-emerald-600 mx-auto mb-2" />
                    <p className="text-xs text-slate-500">Chargement des opportunités...</p>
                  </div>
                ) : filteredOpportunities.length === 0 ? (
                  <div className="p-8 text-center bg-white rounded-xl border border-dashed border-slate-200">
                    <Briefcase className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-semibold text-slate-700">Aucune opportunité active trouvée</p>
                    <p className="text-xs text-slate-400 mt-1">
                      Collez une offre ci-contre pour la rendre accessible aux étudiants via WhatsApp.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[calc(100vh-220px)] overflow-y-auto pr-1">
                    {filteredOpportunities.map((op) => {
                      const badgeTypeColors: Record<string, string> = {
                        STAGE: 'bg-emerald-50 text-emerald-800 border-emerald-200',
                        EMPLOI: 'bg-blue-50 text-blue-800 border-blue-200',
                        ALTERNANCE: 'bg-purple-50 text-purple-800 border-purple-200',
                        CONCOURS: 'bg-indigo-50 text-indigo-800 border-indigo-200',
                        BOURSE: 'bg-amber-50 text-amber-800 border-amber-200',
                      };

                      return (
                        <div
                          key={op.id}
                          className="bg-white rounded-xl p-4 border border-slate-200 hover:border-emerald-400 transition-all shadow-xs"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                                    badgeTypeColors[op.type] || 'bg-slate-100 text-slate-800'
                                  }`}
                                >
                                  {op.type}
                                </span>

                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700">
                                  {op.filiere}
                                </span>

                                <span className="text-[11px] text-slate-500 flex items-center gap-1 font-medium">
                                  <MapPin className="w-3 h-3 text-slate-400" />
                                  {op.city}
                                </span>
                              </div>

                              <h3 className="font-bold text-slate-900 text-sm leading-snug">
                                {op.title}
                              </h3>

                              <p className="text-xs text-emerald-800 font-semibold flex items-center gap-1 mt-0.5">
                                <Building2 className="w-3.5 h-3.5" />
                                {op.company}
                              </p>
                            </div>

                            <button
                              onClick={() => handleDeleteOpportunity(op.id)}
                              className="text-slate-400 hover:text-red-500 p-1 rounded-md transition-colors shrink-0"
                              title="Archiver cette offre"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="mt-2.5 text-xs text-slate-600 line-clamp-3 leading-relaxed">
                            {op.description}
                          </div>

                          <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="text-slate-500">
                              {op.deadline ? (
                                <>
                                  Date limite :{' '}
                                  <span className="font-semibold text-slate-700">
                                    {new Date(op.deadline).toLocaleDateString('fr-FR', {
                                      day: 'numeric',
                                      month: 'short',
                                      year: 'numeric',
                                    })}
                                  </span>
                                </>
                              ) : (
                                'Candidatures ouvertes'
                              )}
                            </span>

                            <div className="flex items-center gap-3">
                              {op.sourceUrl && (
                                <a
                                  href={op.sourceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-blue-600 hover:underline flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" /> Source
                                </a>
                              )}
                              <span className="text-[10px] bg-slate-100 px-2 py-0.5 rounded text-slate-500">
                                {op.sourcePlatform}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* ONGLET 3 : ANNONCES EXPRESS                              */}
        {/* ========================================================= */}
        {activeTab === 'annonces' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7">
              <Card className="border-slate-200 shadow-sm overflow-hidden bg-white">
                <CardHeader className="bg-gradient-to-r from-amber-600 to-amber-700 text-white p-5">
                  <div className="flex items-center gap-2">
                    <Megaphone className="w-5 h-5 text-amber-200" />
                    <CardTitle className="text-lg font-bold text-white">Nouvelle Annonce Express</CardTitle>
                  </div>
                  <CardDescription className="text-amber-100 text-xs mt-1">
                    Message textuel court ou flash d'information injecté directement dans le contexte du bot.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-5 sm:p-6">
                  <form onSubmit={handleCreateAnnonce} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                        Message de l'annonce <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        rows={4}
                        value={annonceMessage}
                        onChange={(e) => setAnnonceMessage(e.target.value)}
                        placeholder="Ex: Le cours de Droit Constitutionnel de ce mardi est exceptionnellement annulé..."
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none transition-all resize-y"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-blue-950 uppercase tracking-wider mb-1.5">
                        Durée de visibilité
                      </label>
                      <select
                        value={annonceExpiresIn}
                        onChange={(e) => setAnnonceExpiresIn(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none"
                      >
                        <option value="1">1 heure</option>
                        <option value="6">6 heures</option>
                        <option value="12">12 heures</option>
                        <option value="24">24 heures (1 jour)</option>
                        <option value="72">3 jours</option>
                        <option value="168">7 jours</option>
                      </select>
                    </div>

                    <Button
                      type="submit"
                      disabled={loadingAnnonce}
                      className="w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3 rounded-xl shadow-md transition-all"
                    >
                      {loadingAnnonce ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin mr-2" />
                          Publication en cours...
                        </>
                      ) : (
                        'Diffuser l\'annonce'
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-blue-950">Annonces actives</h2>
                  <p className="text-xs text-slate-500">Messages temporaires visibles par le bot</p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                  {annonces.length} active{annonces.length > 1 ? 's' : ''}
                </span>
              </div>

              {annonces.length === 0 ? (
                <div className="p-8 text-center bg-white rounded-xl border border-dashed border-slate-200">
                  <Megaphone className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">Aucune annonce active</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {annonces.map((a) => (
                    <div key={a.id} className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">{a.message}</p>
                        <button
                          onClick={() => handleArchiveAnnonce(a.id)}
                          className="text-slate-400 hover:text-red-500 p-1"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-2 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> Expire le{' '}
                        {new Date(a.expiresAt).toLocaleDateString('fr-FR', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        — {a.author}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
