"use client";
import {DossierDateInput} from './dossier-date-input';
import {isDossierDate,displayDate} from '@/lib/dossier-date';
import { api, apiWithEtag, ApiError } from "@/lib/client-api";
import { createVisibilityPoller, hasPendingSiv24Orders } from "@/lib/client-polling";
export { api };
import { ClientLogin } from "./client-login";
import { OrderQuote } from "./order-quote";
import { Brand, BrandMark } from "./brand";
import { ThemeToggle } from "./theme-toggle";
import { KomiAvatar, KomiGuide, KomiStepHelp } from "./komi-guide";
import { ServiceCatalogue } from "./service-catalogue";
import { HomeVehicleEstimator } from "./home-vehicle-estimator";
import {rebuildOcrSuggestions} from '@/lib/document-prefill';
import {mergeProviderSources,providerVehicleIssues} from '@/lib/provider-sources';
import {preparePresidentSiv} from '@/lib/presidentsiv';
import './web-results.css';
import {OrderCorrection} from "./order-correction";
import { WhatsAppDrafts } from "./whatsapp-drafts";
import { validateWhatsAppSupportUrl } from "@/lib/whatsapp-public";
import { OriginalDocumentPanel } from "./original-document";
import { WithdrawalsPanel } from "./withdrawals-panel";
import { cryptoPaymentsPausedMessage } from '@/lib/crypto-availability';
import { useState, useEffect, useRef, type FormEvent } from "react";
import { validateWizardStep, wizardErrorSummary, serverErrorIssue, revealWizardField, wizardFieldDomId, wizardErrorDomId, WIZARD_KEYS, type WizardControl, type WizardIssue } from '@/lib/wizard-validation';
import {
  LayoutDashboard,
  Layers,
  FolderOpen,
  Wallet,
  ArrowUpRight,
  ArrowRight,
  Plus,
  Search,
  Bell,
  ChevronDown,
  ChevronRight,
  Clock,
  ShieldCheck,
  Building2,
  FilePenLine,
  ChartNoAxesCombined,
  CarFront,
  ContactRound,
  FolderCheck,
  Headphones,
  Send,
  Check,
  CheckCheck,
  ArrowDownLeft,
  ArrowUpLeft,
  Upload,
  Download,
  FileText,
  X,
  Menu,
  Settings,
  LogOut,
  Copy,
  ExternalLink,
  CheckCircle2,
  ArrowLeft,
  LifeBuoy,
  Mail,
  LoaderCircle,
  Info,
  SlidersHorizontal,
  Sparkles,
  LockKeyhole,
  MessageCircle,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  initialServices,
  mergeDemoServices,
  initialOrders,
  initialTransactions,
  euro,
  dateFR,
  statusLabels,
  servicePrice, orderPrice, isPaidStatus,
  isVehicleTransferService, usesStructuredCustomer, serviceCustomerName,
  type Service,
  type Order,
  type Transaction,
  type Attachment,
  type OrderStatus,
} from "@/lib/catalog";
import { Modal, Status, Toast } from "./ui";
import AdminPanel from "./admin-panel";
import "./komisio-theme.css";
import "./appearance.css";
type Page = "catalogue" | "dashboard" | "orders" | "wallet" | "admin";
type Payment = {
  provider?: string;
  id: string;
  amount: number;
  currency: string;
  address?: string;
  payAmount?: string | number;
  url?: string;
  status: string;
  createdAt: number;
  expiresAt?: string;
};
export function saveDownload(name: string, data: string, type = "text/plain") {
  const a = document.createElement("a");
  a.href = data.startsWith("data:")
    ? data
    : URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  if (!data.startsWith("data:")) URL.revokeObjectURL(a.href);
}
function mapService(s: any): Service {
  return {
    ...s,
    title: s.name || s.title,
    catalogUpdatedAt: s.updatedAt,
    category: String(s.category).toLowerCase(),
    price: s.priceCents ?? s.price,
    documents: (s.requiredDocuments || s.documents || []).map((d: any) =>
      typeof d === "string" ? d : d.label,
    ),
    documentKeys: s.requiredDocuments?.map((d: any) => d.key),
    documentRequired: s.requiredDocuments?.map((d: any) => d.required),
    documentTypes: s.requiredDocuments?.map((d: any) => d.type || "document"),
    fields: s.fields || [],
    delay: s.turnaround || s.delay || "48 à 72 h",
    icon:
      s.icon ||
      (s.category === "AUTOMOBILE"
        ? "car"
        : s.category === "ASSISTANCE"
          ? "folder"
          : "building"),
  };
}
function mapOrder(o: any): Order {
  const docs = o.documents || [];
  const deliveries = docs.filter((d: any) => d.kind === "DELIVERABLE").map((d:any)=>({...d,name:d.fileName,type:d.mimeType}));
  const delivery = deliveries.at(-1);
  return {
    ...o,
    reference: String(o.number ?? o.reference ?? o.id.slice(-5)),
    serviceTitle: o.serviceName || o.service?.name || o.serviceTitle,
    amount: o.priceCents ?? o.amountCents ?? o.amount,
    documents: docs
      .filter((d: any) => d.kind === "ATTACHMENT"||!d.kind)
      .map((d: any) => ({
        ...d,
        name: d.fileName || d.originalName || d.name,
        type:d.mimeType||d.type,
      })),
    deliverable: delivery
      ? { ...delivery, name: delivery.fileName }
      : o.deliverable,
    providerFeedback:docs.filter((d:any)=>d.kind==="PROVIDER_FEEDBACK"&&d.publishedAt).map((d:any)=>({...d,name:d.fileName,type:d.mimeType})),
    deliverables:deliveries.length?deliveries:o.deliverables||(o.deliverable?[o.deliverable]:[]),
    note:
      [...(o.events || [])].reverse().find((e: any) => e.note)?.note || o.note,
    fields: o.fields || {},
    documentsCount: typeof o.documentsCount === "number" ? o.documentsCount : docs.filter((d: any) => d.kind === "ATTACHMENT" || !d.kind).length,
    summaryOnly: o.summaryOnly === true,
    userName: o.user?.firstName || o.userName,
    documentDefinitions: o.formSnapshot?.requiredDocuments,
  };
}
function mapLedger(entries: any[]): Transaction[] {
  return entries.map((t) => ({
    id: t.id,
    label: t.reason,
    kind:t.kind,
    reservedDelta:t.reservedDeltaCents||0,
    amount: t.amountCents,
    date: t.createdAt,
    status: "CONFIRMED",
    currency:
      t.kind==='ORDER_HOLD'?'Réservation':t.kind==='ORDER_CAPTURE'?'Réservation finalisée':t.kind==='ORDER_RELEASE'?'Libération de réserve':t.kind === "TOPUP"
        ? "Recharge crypto"
        : t.kind === "ADMIN_ADJUSTMENT"
          ? "Ajustement manuel"
          : t.kind === "REFUND"
            ? "Remboursement EUR"
            : "Portefeuille EUR",
  }));
}
export default function PartnerApp({
  initialPage = "catalogue",
}: {
  initialPage?: Page;
}) {
  const [paused,setPaused]=useState<PausedForm[]>([]);
  const [resume,setResume]=useState<PausedForm>();

  const [page, setPage] = useState<Page>(initialPage),
    [services, setServices] = useState(initialServices),
    [orders, setOrders] = useState(initialOrders),
    [balance, setBalance] = useState(125000),
    [reserved, setReserved] = useState(0),
    [transactions, setTransactions] = useState(initialTransactions),
    [ready, setReady] = useState(false),
    [live, setLive] = useState(false),
    [cryptoEnabled, setCryptoEnabled] = useState(false),
    [authError, setAuthError] = useState(""),
    [mustChangePassword, setMustChangePassword] = useState(false),
    [profile, setProfile] = useState({
      firstName: "Thomas",
      lastName: "Dubois",
      username: "thomas_dubois",
      role: "DEMO",
      mustChangePassword: false,
      login: "",
      telegramId: "",
    }),
    [selectedService, setSelectedService] = useState<Service | null>(null),
    [selectedOrder, setSelectedOrder] = useState<Order | null>(null),
    [recharge, setRecharge] = useState(false),
    [support, setSupport] = useState(false),
    [notifications, setNotifications] = useState(false),
    [menu, setMenu] = useState(false),
    [compact, setCompact] = useState(false),
    [account, setAccount] = useState(false),
    [toast, setToast] = useState<{ text: string; error: boolean } | null>(null),
    [orderFilter, setOrderFilter] = useState("all"),
    [orderQuery, setOrderQuery] = useState(""),
    [payment, setPayment] = useState<Payment | null>(null);
  const telegramRef = useRef<(typeof import("@twa-dev/sdk"))["default"] | null>(
    null,
  );
  useEffect(()=>{if(!selectedService)setResume(undefined)},[selectedService]);
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let expandedHeight = window.innerHeight;
    let width = window.innerWidth;
    let frame = 0;
    let settle = 0;
    // Let Safari finish moving its visual viewport. Only reveal the covered
    // part of a field and never scroll the document behind the dialog.
    const revealField = () => {
      const field = document.activeElement;
      const modal = field?.closest<HTMLElement>(".modal");
      if (!modal || !field?.matches("input,textarea,select") || root.dataset.keyboardOpen !== "true") return;
      const box = field.getBoundingClientRect();
      const bounds = modal.getBoundingClientRect();
      const bottom = bounds.bottom - 8;
      const top = bounds.top + 8;
      if (box.bottom > bottom) modal.scrollTop += box.bottom - bottom;
      else if (box.top < top) modal.scrollTop -= top - box.top;
    };
    const measure = () => {
      frame = 0;
      if (viewport && viewport.scale !== 1) return;
      const height = Math.round(viewport?.height || window.innerHeight);
      if (width !== window.innerWidth) {
        width = window.innerWidth;
        expandedHeight = window.innerHeight;
      }
      const editable = document.activeElement?.matches("input,textarea,select");
      if (!editable || height >= expandedHeight - 100) expandedHeight = window.innerHeight;
      root.style.setProperty("--visual-height", height + "px");
      root.style.setProperty("--visual-offset-top", Math.round(viewport?.offsetTop || 0) + "px");
      root.dataset.keyboardOpen = String(!!editable && expandedHeight - height > 100);
      clearTimeout(settle);
      settle = window.setTimeout(revealField, 140);
    };
    // A field switch emits focusout followed by focusin. Measure just once,
    // with the new active element, without briefly restoring the navigation.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      root.style.removeProperty("--visual-height");
      root.style.removeProperty("--visual-offset-top");
      delete root.dataset.keyboardOpen;
    };
  }, []);
  useEffect(() => {
    const fromLocation = (): Page => {
      if (window.location.pathname.startsWith("/admin")) return "admin";
      if (window.location.pathname.startsWith("/wallet")) return "wallet";
      const view = new URLSearchParams(window.location.search).get("view");
      return ["dashboard", "orders", "wallet"].includes(view || "")
        ? (view as Page)
        : "catalogue";
    };
    const sync = () => {
      setPage(fromLocation());
      setMenu(false);
      setNotifications(false);
      setSelectedService(null);
      setSelectedOrder(null);
      setPayment(null);
      setRecharge(false);
      setSupport(false);
      setAccount(false);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 800px)");
    const update = () => {
      setCompact(media.matches);
      if (!media.matches) setMenu(false);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!menu || !compact) return;
    const drawer = document.getElementById("partner-sidebar");
    const opener = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const controls = () =>
      Array.from(
        drawer?.querySelectorAll<HTMLElement>(
          "a[href], button:not(:disabled)",
        ) || [],
      );
    controls()[0]?.focus({ preventScroll: true });
    const close = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setMenu(false);
      }
      if (event.key === "Tab") {
        const items = controls(),
          first = items[0],
          last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.body.style.overflow = oldOverflow;
      if (drawer?.contains(document.activeElement))
        opener?.focus({ preventScroll: true });
    };
  }, [menu, compact]);
  useEffect(() => {
    const sdk = telegramRef.current;
    if (!ready || !sdk?.initData) return;
    const visible =
      page !== "catalogue" ||
      !!(
        selectedService ||
        selectedOrder ||
        payment ||
        recharge ||
        support ||
        account ||
        menu
      );
    if (visible) sdk.BackButton.show();
    else sdk.BackButton.hide();
    const back = () => {
      if (payment) setPayment(null);
      else if (selectedService) setSelectedService(null);
      else if (selectedOrder) setSelectedOrder(null);
      else if (recharge) setRecharge(false);
      else if (support) setSupport(false);
      else if (account) setAccount(false);
      else if (menu) setMenu(false);
      else if (window.history.state?.formaPage) window.history.back();
      else navigate("catalogue");
    };
    sdk.BackButton.onClick(back);
    return () => {
      sdk.BackButton.offClick(back);
    };
  }, [
    ready,
    page,
    selectedService,
    selectedOrder,
    payment,
    recharge,
    support,
    account,
    menu,
  ]);
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const notify = (text: string, error = false) => {
    window.clearTimeout(toastTimer.current);
    setToast({ text, error });
    toastTimer.current = window.setTimeout(() => setToast(null), 4500);
  };
  function clearSession(message: string) {
    setLive(false);
    setAuthError(message);
    setMustChangePassword(false);
    setAccount(false);
    setMenu(false);
    setSupport(false);
    setNotifications(false);
    setSelectedOrder(null);
    setSelectedService(null);
    setRecharge(false);
    setPayment(null);
    setPaused([]);setResume(undefined);
    setServices([]);
    setOrders([]);
    setTransactions([]);
    setBalance(0);
    setReserved(0);
    setOrderQuery("");
    setOrderFilter("all");
    setToast(null);
    setKomiOpen(false);
    setCryptoEnabled(false);
    setProfile({ firstName: "", lastName: "", username: "", role: "", mustChangePassword: false, login: "", telegramId: "" });
    window.history.replaceState({ formaPage: true }, "", "/" + window.location.hash);
    setPage("catalogue");
  }
  async function signOut() {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    clearSession("Vous êtes déconnecté.");
  }
  async function loadLiveSession() {
    const me = await api("/api/me");
    if (!me.user.mustChangePassword) {
      const [catalog, ord] = await Promise.all([
        api(me.user.role === "ADMIN" ? "/api/admin/services" : "/api/catalog"),
        api(me.user.role === "ADMIN" ? "/api/admin/orders" : "/api/orders"),
      ]);
      setServices((catalog.services || catalog).map(mapService));
      setOrders((ord.orders || ord).map(mapOrder));
      setTransactions(mapLedger(me.ledger || []));
      setBalance(me.user.balanceCents ?? 0);
      setReserved(me.user.reservedCents || 0);
    }
    setProfile({ ...me.user, lastName: me.user.lastName || "" });
    setMustChangePassword(!!me.user.mustChangePassword);
    setAuthError("");
    setLive(true);
  }
  async function passwordLogin(login: string, password: string) {
    const initData = telegramRef.current?.initData;
    await api("/api/auth/password", { method: "POST", body: JSON.stringify({ login, password, ...(initData ? { initData } : {}) }) });
    await loadLiveSession();
  }
  async function changePassword(currentPassword: string, password: string) {
    await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword, password }) });
    await loadLiveSession();
  }
  useEffect(() => {
    let cancelled = false;
    let detachTelegram = () => {};
    (async () => {
      let initData = "";
      try {
        const sdk = (await import("@twa-dev/sdk")).default;
        if (cancelled) return;
        telegramRef.current = sdk;
        initData = sdk.initData;
        const updateInsets = () => {
          const root = document.documentElement;
          root.style.setProperty(
            "--tg-height",
            `${sdk.viewportStableHeight || window.innerHeight}px`,
          );
          root.style.setProperty(
            "--tg-safe-top",
            `${sdk.safeAreaInset?.top || 0}px`,
          );
          root.style.setProperty(
            "--tg-safe-bottom",
            `${sdk.safeAreaInset?.bottom || 0}px`,
          );
          root.style.setProperty(
            "--tg-content-safe-top",
            `${sdk.contentSafeAreaInset?.top || 0}px`,
          );
          root.style.setProperty(
            "--tg-content-safe-bottom",
            `${sdk.contentSafeAreaInset?.bottom || 0}px`,
          );
        };
        updateInsets();
        sdk.onEvent("viewportChanged", updateInsets);
        sdk.onEvent("safeAreaChanged", updateInsets);
        sdk.onEvent("contentSafeAreaChanged", updateInsets);
        detachTelegram = () => {
          sdk.offEvent("viewportChanged", updateInsets);
          sdk.offEvent("safeAreaChanged", updateInsets);
          sdk.offEvent("contentSafeAreaChanged", updateInsets);
        };
        if (initData) {
          sdk.ready();
          sdk.expand();
          const chromeColor = document.documentElement.dataset.theme === "dark" ? "#081426" : "#f4f7fc";
          sdk.setHeaderColor(chromeColor);
          sdk.setBackgroundColor(chromeColor);
        }
      } catch {}
      if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        try {
          const saved = JSON.parse(localStorage.getItem("forma-demo-v1") || "null");
          if (saved) {
            setServices(Array.isArray(saved.services) ? mergeDemoServices(saved.services) : initialServices);
            setOrders(saved.orders || initialOrders); setBalance(saved.balance ?? 125000); setTransactions(saved.transactions || initialTransactions);
          }
        } catch {}
      } else {
        try {
          try { await loadLiveSession(); }
          catch (error) {
            if (!(error instanceof ApiError) || error.status !== 401) throw error;
            if (!initData) throw new Error("Accès réservé aux clients disposant d’identifiants Komisio.");
            await api("/api/auth/telegram", { method: "POST", body: JSON.stringify({ initData }) });
            await loadLiveSession();
          }
        } catch (e) { if (!cancelled) setAuthError(e instanceof Error ? e.message : "Connexion impossible."); }
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
      detachTelegram();
    };
  }, []);
  useEffect(() => {
    if (ready && process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
      try {
        localStorage.setItem(
          "forma-demo-v1",
          JSON.stringify({ services, orders, balance, transactions }),
        );
      } catch {
        notify(
          "Stockage local saturé. Réduisez la taille des pièces jointes.",
          true,
        );
      }
    }
  }, [ready, live, authError, services, orders, balance, transactions]);
  useEffect(() => {
    if (!live || mustChangePassword || !cryptoEnabled || !payment ||
        ["CONFIRMED", "EXPIRED", "FAILED"].includes(payment.status)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let checking = false;
    const timer = setInterval(async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const d = await api("/api/payments/" + payment.id, { signal });
        if (signal.aborted) return;
        const p = d.payment || d;
        setPayment((old) =>
          old?.id === payment.id
            ? {
                ...old,
                ...toPayment(p, old.amount, old.currency),
                createdAt: old.createdAt,
              }
            : old,
        );
        if (p.status === "CONFIRMED") {
          window.dispatchEvent(new Event("komisio:refresh"));
          notify("Paiement confirmé.");
        }
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && error.status === 401)
          clearSession("Votre session a expiré. Reconnectez-vous.");
      } finally { checking = false; }
    }, 6000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [live, mustChangePassword, cryptoEnabled, payment?.id, payment?.status]);
  const ordersRef = useRef<Order[]>(orders);
  ordersRef.current = orders;
  const selectedOrderRef = useRef<Order | null>(selectedOrder);
  selectedOrderRef.current = selectedOrder;
  useEffect(() => {
    if (!live || mustChangePassword) return;
    const controller = new AbortController();
    const { signal } = controller;
    let updating = false;
    let refreshRequested = false;
    let ordersEtag: string | null = null;
    const ordersPath = profile.role === "ADMIN" ? "/api/admin/orders" : "/api/orders";
    const refresh = async (includeCatalog = false) => {
      if (document.visibilityState !== "visible" || signal.aborted) return;
      if (updating) { refreshRequested = true; return; }
      updating = true;
      try {
        const [me, ordRes, catalogue, config] = await Promise.all([
          api("/api/me", { signal }),
          apiWithEtag(ordersPath, includeCatalog ? null : ordersEtag, { signal }),
          includeCatalog ? api(profile.role === "ADMIN" ? "/api/admin/services" : "/api/catalog", { signal }) : Promise.resolve(null),
          includeCatalog ? api("/api/config", { signal }) : Promise.resolve(null),
        ]);
        if (signal.aborted) return;
        if (catalogue) setServices((catalogue.services || catalogue).map(mapService));
        if (config) setCryptoEnabled(config.cryptoPaymentsEnabled === true);
        setBalance(me.user.balanceCents); setReserved(me.user?.reservedCents || 0);
        setTransactions(mapLedger(me.ledger || []));
        ordersEtag = ordRes.etag;
        if (!ordRes.notModified) {
          const updated = (ordRes.data.orders || ordRes.data).map(mapOrder);
          setOrders(updated);
          setSelectedOrder((old) => {
            if (!old) return null;
            const summary = updated.find((o: Order) => o.id === old.id);
            if (!summary) return old;
            if (!old.summaryOnly && summary.summaryOnly) {
              const changed =
                summary.status !== old.status ||
                summary.updatedAt !== old.updatedAt ||
                summary.note !== old.note ||
                summary.documentsCount !== old.documentsCount ||
                summary.customerErrorExplanation?.text !== old.customerErrorExplanation?.text;
              return {
                ...old,
                status: summary.status,
                note: summary.note || old.note,
                updatedAt: summary.updatedAt,
                documentsCount: summary.documentsCount,
                customerErrorExplanation: summary.customerErrorExplanation ?? old.customerErrorExplanation,
                summaryOnly: changed,
              };
            }
            return summary;
          });
        }
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && [401, 403].includes(error.status))
          clearSession("Votre accès a changé. Reconnectez-vous.");
      } finally {
        updating = false;
        if (refreshRequested) { refreshRequested = false; void refresh(false); }
      }
    };
    const poller = createVisibilityPoller({
      run: () => refresh(false),
      // Rythme 15 s tant qu'un dossier attend SIV24 ou est ouvert, sinon 45 s.
      getIntervalMs: () => (selectedOrderRef.current || hasPendingSiv24Orders(ordersRef.current)) ? 15000 : 45000,
    });
    const onManualRefresh = () => { void refresh(true); };
    poller.start();
    window.addEventListener("komisio:refresh", onManualRefresh);
    return () => {
      controller.abort();
      poller.stop();
      window.removeEventListener("komisio:refresh", onManualRefresh);
    };
  }, [live, mustChangePassword, profile.role]);
  const [komiOpen, setKomiOpen] = useState(false);
  const [telegramBotUrl, setTelegramBotUrl] = useState<string | null>(null);
  const [whatsappUrl, setWhatsAppUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!authError && !live) return;
    let active = true;
    fetch("/api/config").then(response => response.json()).then(config => {
      if (active && typeof config.telegramBotUrl === "string" && /^https:\/\/t\.me\/[a-zA-Z0-9_]+$/.test(config.telegramBotUrl)) setTelegramBotUrl(config.telegramBotUrl);
      if (active) setWhatsAppUrl(validateWhatsAppSupportUrl(config.whatsappSupportUrl));
      if (active) setCryptoEnabled(config.cryptoPaymentsEnabled === true);
    }).catch(() => {});
    return () => { active = false; };
  }, [authError, live]);
  function navigate(p: Page) {
    if (p !== page) {
      const target =
        p === "admin" ? "/admin/" : p === "catalogue" ? "/" : `/?view=${p}`;
      window.history.pushState(
        { formaPage: true },
        "",
        target + window.location.hash,
      );
    }
    setPage(p);
    setMenu(false);
    setNotifications(false);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function updateOrder(o: Order) {
    const previous = orders.find((x) => x.id === o.id);
    if (
      !live &&
      o.status === "CANCELLED" &&
      previous &&
      isPaidStatus(previous.status)
    )
      balanceChange(
        previous.amount,
        "Remboursement du dossier #" + o.reference,
      );
    setOrders((prev) => prev.map((x) => (x.id === o.id ? o : x)));
    if (selectedOrder?.id === o.id) setSelectedOrder(o);
    if(live)void api('/api/me').then(me=>{setBalance(me.user.balanceCents);setReserved(me.user.reservedCents||0);setTransactions(mapLedger(me.ledger||[]));}).catch(()=>{});
  }
  function balanceChange(amount: number, reason: string) {
    setBalance((b) => b + amount);
    setTransactions((t) => [
      {
        id: crypto.randomUUID(),
        label: reason,
        amount,
        date: new Date().toISOString(),
        status: "CONFIRMED",
        currency: "Ajustement manuel",
      },
      ...t,
    ]);
  }
  async function onCreated(order: Order) {
    setOrders((prev) => [order, ...prev.filter(item => item.id !== order.id)]);
    if (order.status === "PROCESSING" && !live) {
      setBalance((b) => b - order.amount);
      setTransactions((t) => [
        {
          id: crypto.randomUUID(),
          label: order.serviceTitle + " · #" + order.reference,
          amount: -order.amount,
          date: new Date().toISOString(),
          status: "CONFIRMED",
          currency: "Portefeuille EUR",
        },
        ...t,
      ]);
    }
    if (live) window.dispatchEvent(new Event("komisio:refresh"));
    setSelectedService(null);
    setSelectedOrder(order);
    navigate("orders");
    notify("Votre dossier #" + order.reference + " a été créé.");
  }
  const nav = [
    { id: "dashboard", label: "Tableau de bord", icon: LayoutDashboard },
    { id: "catalogue", label: "Catalogue des services", icon: Layers },
    { id: "orders", label: "Mes dossiers", icon: FolderOpen },
    { id: "wallet", label: "Mon portefeuille", icon: Wallet },
  ];
  const pageTitles: Record<Page, string> = {
    dashboard: "Tableau de bord",
    catalogue: "Catalogue des services",
    orders: "Mes dossiers",
    wallet: "Mon portefeuille",
    admin: "Administration",
  };
  const visibleOrders = orders.filter(
    (o) =>
      (orderFilter === "all" || o.status === orderFilter || (orderFilter==="resume"&&["ACTION_REQUIRED","QUOTE_PROPOSED","AWAITING_PAYMENT","PROCESSING","AWAITING_QUOTE"].includes(o.status))) &&
      (!orderQuery ||
        (o.reference + " " + o.serviceTitle + " " + o.customerName)
          .toLowerCase()
          .includes(orderQuery.toLowerCase())),
  );
  const actionOrders = orders.filter((o) => o.status === "ACTION_REQUIRED");
  if (!ready)
    return (
      <main className="auth-screen">
        <div className="brand"><Brand /></div>
        <LoaderCircle className="spin" size={25} />
        <p>Préparation de votre espace partenaire…</p>
      </main>
    );
  if (authError || mustChangePassword || (!live && process.env.NEXT_PUBLIC_DEMO_MODE !== "true"))
    return <ClientLogin key={mustChangePassword ? "change-password" : "login"} message={authError} changePassword={mustChangePassword} onLogin={passwordLogin} onChangePassword={changePassword} onCancel={mustChangePassword && !profile.mustChangePassword ? () => setMustChangePassword(false) : undefined} onSignOut={signOut} />;
  return (
    <div className={`app-shell view-${page}`}>
      {menu && <div className="sidebar-scrim" onClick={() => setMenu(false)} />}
      <aside
        id="partner-sidebar"
        inert={compact && !menu}
        aria-hidden={compact && !menu ? true : undefined}
        className={"sidebar " + (menu ? "is-open" : "")}
      >
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("catalogue");
          }}
        >
          <Brand />
        </a>
        <div className="workspace-switch">
          <div className="workspace-logo">
            <BrandMark />
          </div>
          <div>
            <strong>Espace partenaire</strong>
            <span>Votre activité, simplifiée</span>
          </div>
          <ChevronDown size={15} />
        </div>
        <div className="nav-caption">VOTRE ESPACE</div>
        <nav>
          {nav.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={"nav-item " + (page === id ? "active" : "")}
              onClick={() => navigate(id as Page)}
            >
              <Icon size={19} strokeWidth={1.7} />
              <span>{label}</span>
              {id === "orders" && actionOrders.length > 0 && (
                <b className="nav-count">{actionOrders.length}</b>
              )}
              {page === id && <span className="nav-active-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="help-card">
            <span className="help-icon">
              <Headphones size={21} />
            </span>
            <strong>Une question ?</strong>
            <p>
              Notre équipe vous accompagne
              <br />à chaque étape.
            </p>
            <button
              onClick={() => {
                setMenu(false);
                setSupport(true);
              }}
            >
              Contacter le support <ArrowUpRight size={15} />
            </button>
          </div>
          <button
            className="nav-item"
            onClick={() => {
              navigate("admin");
            }}
          >
            <Settings size={18} strokeWidth={1.7} />
            <span>Administration</span>
            <ArrowUpRight size={14} />
          </button>
          <div className="sidebar-foot">
            <span className="online-dot" /> Tous les services opérationnels
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <button
            className="mobile-menu icon-button"
            aria-label="Ouvrir le menu"
            aria-expanded={menu}
            aria-controls="partner-sidebar"
            onClick={() => setMenu(!menu)}
          >
            <Menu size={22} />
          </button>
          <a
            className="mobile-brand"
            href="/"
            aria-label="Komisio, catalogue"
            onClick={(e) => {
              e.preventDefault();
              navigate("catalogue");
            }}
          >
            <Brand />
            <small>ESPACE PARTENAIRE</small>
          </a>
          <div className="breadcrumb">
            Espace partenaire <ChevronRight size={13} />
            <strong>{pageTitles[page]}</strong>
          </div>
          <div className="header-actions">
            <ThemeToggle />
            <span className="secure-tag">
              <ShieldCheck size={14} /> Espace sécurisé
            </span>
            <div className="header-divider" />
            <button
              className="bell-button icon-button"
              aria-label="Notifications"
              aria-expanded={notifications}
              onClick={() => setNotifications(!notifications)}
            >
              <Bell size={19} />
              {actionOrders.length > 0 && <i />}
            </button>
            <button
              className="profile-button"
              aria-label="Mon compte partenaire"
              onClick={() => setAccount(true)}
            >
              <span className="avatar">
                {profile.firstName?.[0] || "P"}
                {profile.lastName?.[0] || ""}
              </span>
              <div>
                <strong>
                  {profile.firstName} {profile.lastName}
                </strong>
                <span>Partenaire revendeur</span>
              </div>
              <ChevronDown size={14} />
            </button>
          </div>
          {notifications && (
            <div className="notifications-popover">
              <h3>
                Vos notifications <span>{actionOrders.length}</span>
              </h3>
              {actionOrders.length ? (
                actionOrders.map((o) => (
                  <button
                    key={o.id}
                    onClick={() => {
                      setSelectedOrder(o);
                      setNotifications(false);
                    }}
                  >
                    <span className="notification-dot" />
                    <div>
                      <strong>Un document est attendu</strong>
                      <p>
                        Dossier #{o.reference} · {o.customerName}
                      </p>
                      <small>
                        Consulter la demande <ArrowRight size={12} />
                      </small>
                    </div>
                  </button>
                ))
              ) : (
                <p className="muted">
                  Vous êtes à jour. Aucune action en attente.
                </p>
              )}
            </div>
          )}
        </header>
        <main className="main-content">
          {page === "admin" ? (
            live && profile.role !== "ADMIN" ? (
              <section className="empty-state panel">
                <LockKeyhole size={30} />
                <h2>Accès réservé aux administrateurs</h2>
                <p>
                  Votre compte Telegram ne dispose pas des droits
                  d’administration.
                </p>
                <button
                  className="button button-primary"
                  onClick={() => navigate("catalogue")}
                >
                  Revenir au catalogue
                </button>
              </section>
            ) : (
              <AdminPanel
                onCorrected={()=>void loadLiveSession().catch(error=>notify(error.message,true))}
                services={services}
                orders={orders}
                balance={balance}
                onUpdateServices={setServices}
                onUpdateOrder={updateOrder}
                onBalanceChange={balanceChange}
                notify={notify}
                isLive={live}
              />
            )
          ) : (
            <>
              {page !== "catalogue" && <div className="page-heading">
                <div>
                  <div className="eyebrow">VOTRE PARTENAIRE AU QUOTIDIEN</div>
                  <h1>
                    {page === "dashboard" ? (
                      <>
                        Bonjour {profile.firstName}
                        <span className="greeting-dot">.</span>{" "}
                        <span className="wave">☀</span>
                      </>
                    ) : (
                      pageTitles[page]
                    )}
                  </h1>
                  <p>
                    {page === "dashboard"
                      ? "Un seul espace pour toutes les démarches de vos clients."
                      : page === "orders"
                        ? "Retrouvez et suivez tous vos dossiers, à chaque étape."
                        : "Gérez votre solde et retrouvez vos transactions en toute simplicité."}
                  </p>
                </div>
                <div className="heading-date">
                  <span className="online-dot" />{" "}
                  {live ? "Connecté à Telegram" : new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date())}
                </div>
              </div>}
              {page === "dashboard" && (
                <>
                  <div className="welcome-grid">
                    <section className="hero-panel">
                      <div className="hero-copy">
                        <span className="hero-label">
                          <span /> BIENVENUE CHEZ KOMISIO
                        </span>
                        <h2>
                          Vos contacts.
                          <br />
                          <span>De la valeur.</span>
                        </h2>
                        <p>
                          Vous créez les opportunités.
                          <br />
                          Nous faisons avancer les dossiers de vos clients.
                        </p>
                        <button
                          className="hero-link"
                          onClick={() => navigate("catalogue")}
                        >
                          Explorer les services <ArrowRight size={17} />
                        </button>
                      </div>
                      <div className="hero-art komisio-hero-art" aria-hidden="true">
                        <div className="komisio-orbit komisio-orbit-one" />
                        <div className="komisio-orbit komisio-orbit-two" />
                        <div className="komisio-app-icon"><BrandMark /></div>
                        <div className="komisio-art-dot" />
                        <div className="komisio-art-chip"><CheckCircle2 size={17} /><span>Chaque contact compte.</span></div>
                      </div>
                    </section>
                    <section className="wallet-card">
                      <div className="wallet-card-title">
                        <span>
                          <Wallet size={17} /> Votre portefeuille
                        </span>
                        <span className="currency-tag">EUR</span>
                      </div>
                      <div className="wallet-amount">
                        {euro(balance)}
                        <span>Disponible · {euro(reserved)} réservés</span>
                      </div>
                      <button
                        className="button button-primary"
                        onClick={() => setRecharge(true)}
                        disabled={live && !cryptoEnabled}
                      >
                        <Plus size={17} />
                        <span className="label-desktop">
                          {live && !cryptoEnabled ? 'Rechargements suspendus' : 'Recharger mon solde'}
                        </span>
                        <span className="label-mobile">{live && !cryptoEnabled ? 'Indisponible' : 'Recharger'}</span>
                        <ArrowUpRight size={17} />
                      </button>
                      <div className="wallet-coins">
                        <div className="coin-stack">
                          <i className="coin usdt">₮</i>
                          <i className="coin bitcoin">₿</i>
                          <i className="coin ethereum">♦</i>
                        </div>
                        <span>USDT, BTC, ETH & SOL</span>
                        <ShieldCheck size={13} />
                      </div>
                    </section>
                  </div>
                  <div className="activity-strip">
                    <div className="activity-item">
                      <span className="activity-icon lavender">
                        <FolderOpen size={20} />
                      </span>
                      <div>
                        <span>Dossiers en cours</span>
                        <strong>
                          {orders
                            .filter((o) => o.status === "PROCESSING")
                            .length.toString()
                            .padStart(2, "0")}
                          <small>En traitement</small>
                        </strong>
                      </div>
                      <div className="tiny-chart">
                        <i />
                        <i />
                        <i />
                        <i />
                        <i />
                        <i />
                      </div>
                    </div>
                    <div className="activity-item">
                      <span className="activity-icon mint">
                        <FolderCheck size={20} />
                      </span>
                      <div>
                        <span>Dossiers terminés</span>
                        <strong>
                          {orders
                            .filter((o) => o.status === "COMPLETED")
                            .length.toString()
                            .padStart(2, "0")}
                          <small className="green-text">
                            <ArrowUpRight size={12} /> Ce mois-ci
                          </small>
                        </strong>
                      </div>
                    </div>
                    <button
                      className="activity-item action-activity"
                      onClick={() => {
                        setOrderFilter("ACTION_REQUIRED");
                        navigate("orders");
                      }}
                    >
                      <span className="activity-icon peach">
                        <Clock size={20} />
                      </span>
                      <div>
                        <span>Votre attention est requise</span>
                        <strong>
                          {actionOrders.length.toString().padStart(2, "0")}
                          <small>Document à compléter</small>
                        </strong>
                      </div>
                      <ArrowUpRight size={18} />
                    </button>
                  </div>
                </>
              )}
              {page === "catalogue" && <><HomeVehicleEstimator services={services} live={live} onSelect={setSelectedService} whatsappUrl={whatsappUrl} onSupport={() => setSupport(true)} /><ServiceCatalogue services={services} onSelect={setSelectedService} onHelp={() => setKomiOpen(true)} /></>}
              {paused.length>0&&<section className="panel paused-forms">
                <h2>À reprendre dans cet onglet</h2>
                <p>Ces saisies sont conservées jusqu’au rechargement de la page ou à la déconnexion.</p>
                {paused.map(item=>{
                  const service=services.find(s=>s.id===item.serviceId);
                  return <div key={item.key}>
                    <strong>{service?.title||item.serviceId} · {item.name||item.answers.immatriculation||item.manual.registration||item.docs.length+" pièce(s)"}</strong>
                    <button className="button button-primary" disabled={!service} onClick={()=>{if(service){setResume(item);setSelectedService(service)}}}>Reprendre</button>
                    <button className="button button-secondary" onClick={()=>{if(window.confirm("Retirer cette saisie de cet onglet ?"))setPaused(old=>old.filter(v=>v.key!==item.key))}}>Retirer</button>
                  </div>
                })}
              </section>}
              {page === "orders" && <WhatsAppDrafts services={services} isLive={live} notify={notify} onSubmitted={() => { if (live) void loadLiveSession().catch(error => notify(error.message, true)); }} />}
              {(page === "orders" || page === "dashboard") && (
                <section className="panel orders-panel reseller-orders">
                  <div className="section-heading">
                    <div>
                      <h2>
                        {page === "dashboard"
                          ? "Vos derniers dossiers"
                          : "Tous vos dossiers"}{" "}
                        <span className="count-pill">{orders.length}</span>
                      </h2>
                      <p>Un suivi transparent du début à la fin.</p>
                    </div>
                    <button
                      className="button button-primary"
                      onClick={() => navigate("catalogue")}
                    >
                      <Plus size={16} /> Nouveau dossier
                    </button>
                  </div>
                  <div className="orders-toolbar">
                    <div className="category-tabs">
                      {[
                        { id: "all", label: "Tous" },
                        { id: "resume", label: "À reprendre" },
                        { id: "PROCESSING", label: "En cours" },
                        { id: "ACTION_REQUIRED", label: "À corriger" },
                        { id: "COMPLETED", label: "Terminés" },
                        { id: "AWAITING_QUOTE", label: "À chiffrer" },
                        { id: "QUOTE_PROPOSED", label: "Devis reçus" },
                        { id: "QUOTE_REJECTED", label: "Devis refusés" },
                        { id: "AWAITING_PAYMENT", label: "À confirmer" },
                      ].map((t) => (
                        <button
                          key={t.id}
                          className={orderFilter === t.id ? "selected" : ""}
                          onClick={() => setOrderFilter(t.id)}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <label className="search-box">
                      <Search size={16} />
                      <input
                        value={orderQuery}
                        onChange={(e) => setOrderQuery(e.target.value)}
                        type="search"
                        aria-label="Rechercher un dossier"
                        placeholder="Client, service, référence…"
                      />
                    </label>
                  </div>
                  <div className="table-scroll">
                    <table className="data-table" role="table">
                      <thead role="rowgroup">
                        <tr role="row">
                          <th scope="col" role="columnheader">
                            Dossier / Service
                          </th>
                          <th scope="col" role="columnheader">
                            Client final
                          </th>
                          <th scope="col" role="columnheader">
                            Date
                          </th>
                          <th scope="col" role="columnheader">
                            Montant
                          </th>
                          <th scope="col" role="columnheader">
                            Statut
                          </th>
                          <th />
                        </tr>
                      </thead>
                      <tbody role="rowgroup">
                        {visibleOrders.map((o) => (
                          <tr
                            role="row"
                            key={o.id}
                            onClick={() => setSelectedOrder(o)}
                          >
                            <td
                              role="cell"
                              data-label="Dossier"
                              className="card-row-title"
                            >
                              <strong>#{o.reference}</strong>
                              <span>{o.serviceTitle}</span>
                            </td>
                            <td role="cell" data-label="Client">
                              {o.customerName}
                            </td>
                            <td role="cell" data-label="Date">
                              {dateFR(o.createdAt)}
                            </td>
                            <td
                              role="cell"
                              data-label="Montant"
                              className="table-amount"
                            >
                              {orderPrice(o)}
                            </td>
                            <td role="cell" data-label="Statut">
                              <Status status={o.status} />
                            </td>
                            <td role="cell" className="card-row-action">
                              <button
                                className="button button-secondary"
                                aria-label={(o.status==="ACTION_REQUIRED"?"Reprendre le dossier ":"Voir le dossier ") + o.reference}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedOrder(o);
                                }}
                              >
                                {o.status==="ACTION_REQUIRED"?"Reprendre":o.status==="PROCESSING"?"Reprendre / suivre":"Voir le dossier"} <ArrowUpRight size={17} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!visibleOrders.length && (
                    <div className="empty-state">
                      <FolderOpen size={30} />
                      <h3>Aucun dossier dans cette sélection</h3>
                      <p>Vos nouvelles commandes apparaîtront ici.</p>
                    </div>
                  )}
                </section>
              )}
              {page === "wallet" && (
                <>
                  {live && !cryptoEnabled && <div className="notice" role="status"><Info size={18}/><div><p>La recharge crypto est suspendue. Contactez le support pour une recharge manuelle de votre portefeuille.</p><button type="button" className="button button-secondary" onClick={()=>setSupport(true)}>Contacter le support</button></div></div>}
                  <div className="wallet-overview">
                    <section className="balance-panel">
                      <div className="eyebrow">VOTRE SOLDE DISPONIBLE</div>
                      <h2>{euro(balance)}</h2>
                      <p><strong>{euro(reserved)} réservés</strong> pour vos dossiers en cours. Débit définitif à la livraison.</p>
                      <button
                        className="button button-primary"
                        onClick={() => setRecharge(true)}
                        disabled={live && !cryptoEnabled}
                      >
                        <Plus size={17} /> Recharger mon portefeuille
                      </button>
                      <div className="balance-safe">
                        <ShieldCheck size={16} /> Validation des paiements après
                        confirmation du réseau
                      </div>
                    </section>
                    <section className="wallet-info panel">
                      <span className="service-icon">
                        <Wallet size={23} />
                      </span>
                      <h3>La crypto, en toute simplicité.</h3>
                      <p>
                        Rechargez en USDT (TRC20 ou ERC20), Bitcoin, Ethereum ou
                        Solana. Le montant confirmé est crédité en euros pour
                        régler vos dossiers.
                      </p>
                      <div className="payment-methods">
                        <span>₮ USDT</span>
                        <span>₿ BTC</span>
                        <span>♦ ETH</span>
                        <span>≋ SOL</span>
                      </div>
                      <small>
                        Le taux et les frais du réseau sont indiqués à la
                        création de votre paiement.
                      </small>
                    </section>
                  </div>
                  <WithdrawalsPanel isLive={live} balance={balance} onBalanceChange={balanceChange} notify={notify} onRefresh={async () => {
                    const me = await api("/api/me");
                    setBalance(me.user.balanceCents); setReserved(me.user?.reservedCents || 0);
                    setTransactions(mapLedger(me.ledger || []));
                  }} />
                  <section className="panel transaction-panel reseller-transactions">
                    <div className="section-heading">
                      <div>
                        <h2>Historique des transactions</h2>
                        <p>
                          Retrouvez tous les mouvements de votre portefeuille.
                        </p>
                      </div>
                      <button
                        className="button button-secondary"
                        onClick={() =>
                          saveDownload(
                            "transactions-komisio.csv",
                            "Date;Libellé;Variation disponible EUR;Variation réservé EUR;Statut\n" +
                              transactions
                                .map((t) =>
                                  [t.date, t.label, t.amount / 100, (t.reservedDelta||0)/100, t.status]
                                    .map(
                                      (v) =>
                                        '\"' +
                                        String(v)
                                          .replace(/^[=+@-]/, "' $&")
                                          .replaceAll('\"', '\"\"') +
                                        '\"',
                                    )
                                    .join(";"),
                                )
                                .join("\n"),
                            "text/csv;charset=utf-8",
                          )
                        }
                      >
                        <Download size={15} /> Exporter
                      </button>
                    </div>
                    <div className="table-scroll">
                      <table className="data-table" role="table">
                        <thead role="rowgroup">
                          <tr role="row">
                            <th scope="col" role="columnheader">
                              Transaction
                            </th>
                            <th scope="col" role="columnheader">
                              Date
                            </th>
                            <th scope="col" role="columnheader">
                              Moyen de paiement
                            </th>
                            <th scope="col" role="columnheader">
                              Montant
                            </th>
                            <th scope="col" role="columnheader">
                              Statut
                            </th>
                          </tr>
                        </thead>
                        <tbody role="rowgroup">
                          {transactions.map((t) => (
                            <tr role="row" key={t.id}>
                              <td
                                role="cell"
                                data-label="Transaction"
                                className="card-row-title"
                              >
                                <div className="transaction-name">
                                  <span
                                    className={
                                      "transaction-icon " +
                                      (t.amount > 0 ? "credit" : "debit")
                                    }
                                  >
                                    {t.amount > 0 ? (
                                      <ArrowDownLeft size={18} />
                                    ) : (
                                      <ArrowUpRight size={18} />
                                    )}
                                  </span>
                                  <strong>{t.label}</strong>
                                </div>
                              </td>
                              <td role="cell" data-label="Date">
                                {dateFR(t.date)}
                              </td>
                              <td role="cell" data-label="Paiement">
                                {t.currency}
                              </td>
                              <td
                                role="cell"
                                data-label="Montant"
                                className={
                                  t.amount > 0
                                    ? "green-text table-amount"
                                    : "table-amount"
                                }
                              >
                                {t.kind==='ORDER_CAPTURE'?`${euro(Math.abs(t.reservedDelta||0))} finalisés`:<>{t.amount > 0 ? "+" : ""}{euro(t.amount)}</>}
                              </td>
                              <td role="cell" data-label="Statut">
                                <span
                                  className={
                                    "status " +
                                    (t.status === "CONFIRMED"
                                      ? "status-completed"
                                      : "status-awaiting_payment")
                                  }
                                >
                                  <i />
                                  {t.status === "CONFIRMED"
                                    ? "Confirmé"
                                    : t.status === "PENDING"
                                      ? "En attente"
                                      : "Expiré"}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              )}
            </>
          )}
          <footer className="page-footer">
            <span>© 2026 Komisio. Vos contacts ont de la valeur.</span>
            <div>
              <span className="demo-tag">
                <i />
                {live ? "Connecté à Telegram" : "Mode démonstration"}
              </span>
              <button
                onClick={() => {
                  setMenu(false);
                  setSupport(true);
                }}
              >
                Besoin d’aide ? <ArrowUpRight size={12} />
              </button>
            </div>
          </footer>
        </main>
      </div>
      <nav className="mobile-bottom-nav" aria-label="Navigation principale">
        {nav.map(({ id, icon: Icon }) => (
          <button
            key={id}
            aria-current={page === id ? "page" : undefined}
            className={page === id ? "active" : ""}
            onClick={() => navigate(id as Page)}
          >
            <span className="bottom-nav-icon">
              <Icon size={22} strokeWidth={page === id ? 2.2 : 1.7} />
              {id === "orders" && actionOrders.length > 0 && (
                <b>{actionOrders.length}</b>
              )}
            </span>
            <span>
              {
                {
                  dashboard: "Accueil",
                  catalogue: "Services",
                  orders: "Dossiers",
                  wallet: "Portefeuille",
                }[id]
              }
            </span>
          </button>
        ))}
        <button type="button" aria-label="Ouvrir Komi, le guide des services"
          aria-haspopup="dialog" aria-expanded={komiOpen} onClick={() => setKomiOpen(true)}>
          <span className="bottom-nav-icon"><KomiAvatar small /></span>
          <span>Komi</span>
        </button>
      </nav>
      <KomiGuide page={page} services={services} open={komiOpen} onOpenChange={setKomiOpen} onSelect={setSelectedService} onNavigate={navigate} actionCount={actionOrders.length} />
      {selectedService && (
        <OrderWizard
          service={selectedService}
          resume={resume?.serviceId===selectedService.id?resume:undefined}
          onPause={form=>{
            setPaused(old=>[form,...old.filter(item=>item.key!==form.key)]);
            setSelectedService(null);
            navigate("orders");
          }}
          cryptoEnabled={!live || cryptoEnabled}
          balance={balance}
          live={live}
          onClose={() => setSelectedService(null)}
          onCreated={order=>{
            if(resume)setPaused(old=>old.filter(item=>item.key!==resume.key));
            return onCreated(order);
          }}
          notify={notify}
          onPayment={setPayment}
        />
      )}
      {selectedOrder && (
        <OrderDetail
          order={selectedOrder}
          services={services}
          onCorrected={()=>{setSelectedOrder(null);void loadLiveSession().catch(error=>notify(error.message,true));}}
          cryptoEnabled={!live || cryptoEnabled}
          live={live}
          onClose={() => setSelectedOrder(null)}
          onUpdate={updateOrder}
          notify={notify}
          balance={balance}
          onWalletPay={async o => {
            if (live) {
              const raw = await api(`/api/orders/${o.id}/confirm`, { method: "POST" });
              updateOrder(mapOrder(raw.order || raw));
              const me = await api("/api/me"); setBalance(me.user.balanceCents); setReserved(me.user?.reservedCents || 0); setTransactions(mapLedger(me.ledger || []));
            } else {
              if (balance < o.amount) throw new Error("Solde insuffisant. Rechargez votre portefeuille ou choisissez la crypto.");
              balanceChange(-o.amount, `Paiement du dossier #${o.reference}`);
              updateOrder({ ...o, status: "PROCESSING" });
            }
          }}
          onPay={async (o) => {
            if (live && !cryptoEnabled) { notify(cryptoPaymentsPausedMessage,true); return; }
            if (live) {
              try {
                const d = await api("/api/payments", {
                  method: "POST",
                  body: JSON.stringify({
                    orderId: o.id,
                    amountCents: o.amount,
                    payCurrency: "usdttrc20",
                    idempotencyKey: crypto.randomUUID(),
                  }),
                });
                setPayment(toPayment(d.payment || d, o.amount, "usdttrc20"));
              } catch (e) {
                notify((e as Error).message, true);
              }
            } else {
              setPayment({
                id: "demo-" + o.id,
                amount: o.amount,
                currency: "usdttrc20",
                status: "PENDING",
                createdAt: Date.now(),
              });
            }
          }}
        />
      )}
      {recharge && (
        <RechargeModal
          live={live}
          cryptoEnabled={!live || cryptoEnabled}
          onClose={() => setRecharge(false)}
          onPayment={(p) => {
            setRecharge(false);
            setPayment(p);
          }}
          notify={notify}
        />
      )}
      {payment && (
        <PaymentModal
          payment={payment}
          live={live}
          cryptoEnabled={!live || cryptoEnabled}
          onClose={() => setPayment(null)}
          onDemoConfirm={() => {
            if (payment.id.includes("order-")) {
              const id = payment.id.replace("demo-", "");
              const order = orders.find((o) => o.id === id);
              if (order) updateOrder({ ...order, status: "PROCESSING" });
            } else {
              balanceChange(
                payment.amount,
                "Rechargement simulé · " + payment.currency.toUpperCase(),
              );
            }
            setPayment({ ...payment, status: "CONFIRMED" });
            notify("Simulation validée. Aucun paiement réel n’a été effectué.");
          }}
          notify={notify}
        />
      )}
      {support && (
        <Modal
          title="Un partenaire à votre écoute"
          subtitle="Nous vous aidons à faire avancer vos dossiers."
          onClose={() => setSupport(false)}
        >
          <div className="support-hero">
            <Headphones size={32} />
            <h3>Comment pouvons-nous vous aider ?</h3>
            <p>
              Pour une demande sur un dossier, indiquez sa référence. Notre
              équipe est disponible du lundi au vendredi, de 9 h à 18 h.
            </p>
          </div>
          <div className="notice">
            <Info size={18} />
            <p>
              {live
                ? "Envoyez votre question au bot : elle sera transmise à l’équipe. Vous pouvez aussi répondre directement depuis le suivi du dossier."
                : "Vous explorez la démonstration. Configurez le compte de support dans votre déploiement pour activer la mise en relation."}
            </p>
          </div>
          {whatsappUrl ? <a className="button full-width support-whatsapp-button" href={whatsappUrl} target="_blank" rel="noopener noreferrer"><MessageCircle size={17} /> Écrire sur WhatsApp <ArrowUpRight size={15} /></a> : <div className="support-whatsapp-unconfigured"><strong>Assistance WhatsApp</strong>{live ? "Le numéro de l’équipe n’est pas encore configuré. Votre interlocuteur doit l’activer pour recevoir vos messages." : "Le bouton ouvrira WhatsApp dès que le numéro de l’équipe sera configuré sur la version réelle."}</div>}
          {live && telegramBotUrl && <a className="button button-primary full-width" href={`${telegramBotUrl}?start=support`} target="_blank" rel="noopener noreferrer">Contacter le support Telegram <Send size={16} /></a>}
          <button
            className="button button-secondary full-width"
            onClick={() => setSupport(false)}
          >
            C’est compris <Check size={16} />
          </button>
        </Modal>
      )}
      {account && (
        <Modal
          title="Votre compte partenaire"
          onClose={() => setAccount(false)}
        >
          <div className="account-profile">
            <span className="avatar large-avatar">
              {profile.firstName?.[0]}
              {profile.lastName?.[0]}
            </span>
            <h3>
              {profile.firstName} {profile.lastName}
            </h3>
            <p>{profile.login || (profile.username ? "@" + profile.username : "Compte partenaire")}</p>
          </div>
          <div className="notice">
            <ShieldCheck size={19} />
            <p>
              {live
                ? profile.telegramId ? "Votre compte est relié à Telegram. Retrouvez ici vos tarifs personnalisés et vos dossiers." : "Votre accès et vos tarifs sont gérés par votre interlocuteur Komisio. Connectez-vous avec les mêmes identifiants dans la Mini App pour relier Telegram."
                : "Profil de démonstration. Les données et documents de cet espace sont enregistrés dans ce navigateur."}
            </p>
          </div>
          {live && <>{profile.login && <button className="button button-secondary full-width" onClick={() => { setAccount(false); setMustChangePassword(true); }}>Changer mon mot de passe</button>}<button className="button button-secondary full-width" onClick={() => void signOut().catch(e => notify(e.message, true))}><LogOut size={16} /> Me déconnecter</button></>}
          {!live && (
            <button
              className="button button-secondary full-width"
              onClick={() => {
                localStorage.removeItem("forma-demo-v1");
                setServices(initialServices);
                setOrders(initialOrders);
                setBalance(125000);
                setTransactions(initialTransactions);
                setAccount(false);
                notify("La démonstration a été réinitialisée.");
              }}
            >
              Réinitialiser la démonstration
            </button>
          )}
        </Modal>
      )}
      {toast && <Toast text={toast.text} error={toast.error} />}
    </div>
  );
}
function toPayment(p: any, amount: number, currency: string): Payment {
  return {
    id: p.id,
    provider: p.provider,
    amount: p.amountCents ?? amount,
    currency: p.payCurrency || currency,
    address: p.payAddress || p.pay_address,
    payAmount: p.payAmount ?? p.pay_amount,
    url: p.invoiceUrl || p.invoice_url,
    status: p.status || "PENDING",
    createdAt: Date.now(),
    expiresAt: p.expiresAt,
  };
}
function readAttachment(file: File, key: string, kind: "document" | "image" | "video" = "document"): Promise<Attachment> {
  if (kind === "video") {
    if (!file.size || file.size > 25 * 1024 * 1024) return Promise.reject(new Error("Vidéo : 25 Mo maximum."));
    if (!["video/mp4", "video/quicktime"].includes(file.type) && !/\.(mp4|mov)$/i.test(file.name)) return Promise.reject(new Error("Choisissez une vidéo MP4 ou MOV."));
    // A static demo cannot transmit a large video. Keep metadata without filling browser storage.
    return Promise.resolve({ id: crypto.randomUUID(), name: file.name, fieldKey: key, type: file.type || "video/mp4" });
  }
  return new Promise((resolve, reject) => {
    if (file.size > 2 * 1024 * 1024)
      return reject(
        Error("En démonstration, chaque document est limité à 2 Mo."),
      );
    if (!(kind === "image" ? ["image/jpeg", "image/png"] : ["application/pdf", "image/jpeg", "image/png"]).includes(file.type))
      return reject(Error(kind === "image" ? "Photos acceptées : JPG et PNG." : "Formats acceptés : PDF, JPG et PNG."));
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: crypto.randomUUID(),
        name: file.name,
        fieldKey: key,
        data: String(reader.result),
        type: file.type,
      });
    reader.onerror = () => reject(Error("Impossible de lire le document."));
    reader.readAsDataURL(file);
  });
}
type WebReading={ocrStatus:string;warnings:string[];detectedKeys?:string[];extraction:Record<string,unknown>};
type PausedForm={
  key:string;serviceId:string;step:number;name:string;email:string;message:string;
  manual:Record<string,string>;answers:Record<string,string>;docs:Attachment[];
  readings:Record<string,WebReading>;
};
function OrderWizard({
  resume,onPause,
  service,
  balance,
  live,
  cryptoEnabled = true,
  onClose,
  onCreated,
  notify,
  onPayment,
}: {
  resume?:PausedForm;
  onPause:(form:PausedForm)=>void;
  service: Service;
  balance: number;
  live: boolean;
  cryptoEnabled?: boolean;
  onClose: () => void;
  onCreated: (order: Order) => void;
  notify: (m: string, e?: boolean) => void;
  onPayment: (p: Payment) => void;
}) {
  const prefill=live&&service.category==='automobile';
  const [readings,setReadings]=useState<Record<string,WebReading>>(resume?.readings??{});
  const [message,setMessage]=useState(resume?.message??'');
  const [manual,setManual]=useState<Record<string,string>>(resume?.manual??{});
  const [answers,setAnswers]=useState<Record<string,string>>(resume?.answers??{});
  const [routes,setRoutes]=useState<{id:string;label:string;group?:boolean}[]|null>(null);
  const [route,setRoute]=useState('');
  const [routeError,setRouteError]=useState(false);
  useEffect(()=>{
    if(!live)return;
    let active=true;
    api('/api/orders/destinations').then((rows:{id:string;label:string;group?:boolean}[])=>{
      if(!active)return;
      setRoutes(rows);
      const groups=rows.filter(row=>row.group);
      if(groups.length===1)setRoute(groups[0].id);
      else if(rows.length===1)setRoute(rows[0].id);
    }).catch(()=>{if(active){setRouteError(true);setRoutes([]);}});
    return ()=>{active=false;};
  },[live]);
  const evidence=Object.entries(readings).map(([fieldKey,reading])=>({fieldKey,extraction:reading.extraction}));
  const rebuilt=rebuildOcrSuggestions(manual,{},evidence);
  const fields={...rebuilt.fields,...manual};
  const setFields=(next:Record<string,string>)=>setManual(old=>({...old,...Object.fromEntries(Object.entries(next).filter(([k,v])=>v!==fields[k]))}));
  const source=mergeProviderSources(fields,evidence);
  const provider=live&&service.supplierForm?preparePresidentSiv({number:1,serviceId:service.id,serviceName:service.title,customerName:'',fields:source},answers):null;
  const supplierFields=provider?Array.from(new Map(provider.fields.map(f=>[f.key,f])).values()):[];
  const confirmedValues=Object.fromEntries(supplierFields.map(f=>[f.key,f.value]));
  const vehicleIssues=providerVehicleIssues(evidence,confirmedValues.immatriculation||fields.registration);
  const problems=[...vehicleIssues,...(provider?.issues||[])];
  async function assist(){
    if(busy)return;
    setBusy(true);
    try{
      const {next}=await api('/api/orders/assist',{method:'POST',body:JSON.stringify({serviceId:service.id,text:message,values:confirmedValues})});
      const count=Object.keys(next).length;
      if(count){setAnswers(prev=>({...prev,...next}));setMessage('');}
      notify(count?count+' information(s) à vérifier dans le formulaire.':'Aucune information supplémentaire identifiée. Vérifiez les champs ci-dessous.');
    }catch(error){notify((error as Error).message,true);}
    finally{setBusy(false);}
  }
  const autoCount=provider?supplierFields.filter(f=>f.value&&!(f.key in answers)&&evidence.length).length:Object.keys(rebuilt.state.automatic||{}).length;
  const [step, setStep] = useState(resume?.step??(prefill&&service.documents.length?1:!service.supplierForm&&usesStructuredCustomer(service.id) && service.fields.length === 0 ? (service.documents.length ? 1 : 2) : 0)),
    [name, setName] = useState(resume?.name??""),
    [email, setEmail] = useState(resume?.email??""),
    [docs, setDocs] = useState<Attachment[]>(resume?.docs??[]),
    [method] = useState<"WALLET" | "CRYPTO">("WALLET"),
    [payCurrency, setPayCurrency] = useState("usdttrc20"),
    [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false);
  const key = useRef(resume?.key??crypto.randomUUID());
  function pause(){
    if(!busy)onPause({key:key.current,serviceId:service.id,step,name,email,message,manual,answers,docs,readings});
  }
  const formRef = useRef<HTMLFormElement>(null);
  // Validation contrôlée par Komisio : l’étape dont « Continuer » a été bloqué, et l’erreur serveur du dernier envoi.
  const [checkedStep,setCheckedStep]=useState<number|null>(null);
  const [serverIssue,setServerIssue]=useState<WizardIssue|null>(null);
  const pendingReveal=useRef<string|null>(null);
  const isVehicleTransfer = isVehicleTransferService(service.id);
  const structuredCustomer = usesStructuredCustomer(service.id);
  const direct=service.directProcessing===true;
  const requiresQuote = !direct&&!!service.requiresQuote;
  const customerName = serviceCustomerName(service.id, fields, name);
  const visibleSteps = [
    { id: 0, label: structuredCustomer ? "Informations du dossier" : "Informations client" },
    { id: 1, label: "Documents" },
    { id: 2, label: requiresQuote ? "Envoi du dossier" : "Confirmation" },
  ].filter(item => item.id === 2 || (item.id === 0 ? !!provider || !structuredCustomer || service.fields.length > 0 : service.documents.length > 0));
  if(prefill)visibleSteps.sort((a,b)=>[1,0,2].indexOf(a.id)-[1,0,2].indexOf(b.id));
  const stepIndex = visibleSteps.findIndex(item => item.id === step);
  useEffect(() => {
    const modal = formRef.current?.closest(".modal");
    if (modal) modal.scrollTo({ top: 0, behavior: "auto" });
  }, [step]);
  async function upload(file: File, fieldKey: string) {
    setBusy(true);
    try {
      let attachment: Attachment;
      if (live) {
        const body = new FormData();
        body.append("file", file);
        if(prefill)body.append("prefill","1");
        body.append("serviceId", service.id);
        body.append("fieldKey", fieldKey);
        const d = await api("/api/documents", { method: "POST", body });
        const a = d.document || d;
        setReadings(prev=>({...prev,[fieldKey]:a.reading||{ocrStatus:'NOT_APPLICABLE',warnings:[],extraction:{}}}));
        setConsent(false);
        attachment = { id: a.id, name: a.fileName || file.name, fieldKey };
      } else attachment = await readAttachment(file, fieldKey, service.documentTypes?.[service.documentKeys?.indexOf(fieldKey) ?? -1] || "document");
      setDocs((prev) => [
        ...prev.filter((d) => d.fieldKey !== fieldKey),
        attachment,
      ]);
      notify(!live && attachment.type?.startsWith("video/") ? "Vidéo sélectionnée. En démo, aucun fichier vidéo n’est transmis." : "Document ajouté.");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  const missingDocuments=service.documents.flatMap((label, i) =>
    service.documentRequired?.[i] !== false &&
    !docs.some(
      (d) => d.fieldKey === (service.documentKeys?.[i] || label)||readings[d.fieldKey]?.detectedKeys?.includes(service.documentKeys?.[i]||label),
    ) ? [{ key: service.documentKeys?.[i] || label, label }] : []);
  const knownFields:{key:string;label:string}[]=provider
    ? supplierFields.map(f=>({key:f.key,label:f.label.replace("AAAA-MM-JJ","JJ/MM/AAAA")}))
    : [...(structuredCustomer?[]:[{key:WIZARD_KEYS.customerName,label:'Nom complet du client'},{key:WIZARD_KEYS.customerEmail,label:'Adresse e-mail'}]),...service.fields.map(f=>({key:f.key,label:f.label}))];
  function stepControls(target:number):WizardControl[]{
    if(target===0){
      if(provider)return supplierFields.map(f=>({key:f.key,label:f.label.replace("AAAA-MM-JJ","JJ/MM/AAAA"),value:f.value,required:f.required,type:f.type,dateInput:isDossierDate(f),field:f,disabled:busy}));
      return [
        ...(structuredCustomer?[]:[
          {key:WIZARD_KEYS.customerName,label:'Nom complet du client',value:name,required:true},
          {key:WIZARD_KEYS.customerEmail,label:'Adresse e-mail',value:email,type:'email'},
        ]),
        ...service.fields.map((f):WizardControl=>({key:f.key,label:f.label,value:fields[f.key]||"",required:f.required,type:f.type,
          min:f.type==='number'?0:undefined,step:f.type==='number'?1:undefined,dateInput:isDossierDate(f),field:f})),
      ];
    }
    if(target===2)return [
      ...(live&&routes&&routes.length?[{key:WIZARD_KEYS.route,label:'Envoi WhatsApp du résultat et des pièces',value:route,required:true,type:'select'}]:[]),
      {key:WIZARD_KEYS.consent,label:'Confirmation de l’exactitude des informations',value:'',required:true,type:'checkbox',checked:consent},
    ];
    return [];
  }
  function validateStep(target:number):WizardIssue[]{
    return validateWizardStep({step:target,controls:stepControls(target),missing:provider?.missing,problems,missingDocuments,knownFields});
  }
  const firstIssueKey=(issues:WizardIssue[])=>issues.find(issue=>issue.key!==null)?.key??null;
  function revealIssues(issues:WizardIssue[]){
    const key=firstIssueKey(issues);
    requestAnimationFrame(()=>{
      const target=key?document.getElementById(wizardFieldDomId(key)):null;
      const summary=formRef.current?.querySelector<HTMLElement>('.wizard-error-summary');
      if(target)revealWizardField(target.closest<HTMLElement>('label')??target);
      else if(summary){summary.focus({preventScroll:true});revealWizardField(summary,{focus:false});}
    });
  }
  const stepIssues=checkedStep===step?validateStep(step):[];
  const summaryIssues:WizardIssue[]=step===2&&serverIssue?[serverIssue,...stepIssues]:stepIssues;
  const fieldError=(key:string)=>stepIssues.find(issue=>issue.key===key)?.message??(step===0&&serverIssue?.key===key?serverIssue.message:undefined);
  const fieldProps=(key:string)=>{
    const error=fieldError(key);
    return {'data-wizard-key':key,id:wizardFieldDomId(key),...(error?{'aria-invalid':true as const,'aria-describedby':wizardErrorDomId(key)}:{})};
  };
  const fieldMessage=(key:string)=>{
    const error=fieldError(key);
    return error?<small className="wizard-field-error" id={wizardErrorDomId(key)}>{error}</small>:null;
  };
  useEffect(()=>{
    const key=pendingReveal.current;
    if(key===null||checkedStep!==step)return;
    pendingReveal.current=null;
    const target=document.getElementById(wizardFieldDomId(key));
    if(target)revealWizardField(target.closest<HTMLElement>('label')??target);
  },[step,checkedStep]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if(busy)return;
    if (step < 2) {
      const issues=validateStep(step);
      setCheckedStep(step);
      if(issues.length){revealIssues(issues);return;}
      setCheckedStep(null);
      setStep(visibleSteps[stepIndex + 1]?.id ?? 2);
      return;
    }
    // Reprise d’un dossier mis en pause directement à la confirmation : mêmes contrôles que les étapes précédentes.
    for (const previous of visibleSteps.filter(item=>item.id<2).map(item=>item.id)) {
      const issues=validateStep(previous);
      if(issues.length){setStep(previous);setCheckedStep(previous);pendingReveal.current=firstIssueKey(issues);return;}
    }
    if (!consent || (live&&(routes===null||routeError||(!route&&routes.length>0)))) return;
    setServerIssue(null);
    setBusy(true);
    try {
      if (live) {
        const d = await api("/api/orders", {
          method: "POST",
          body: JSON.stringify({
            serviceId: service.id,
            expectedBillingMode:direct?'DIRECT':'PREPAID',
            ...(structuredCustomer ? {} : { customerName: name, customerEmail: email || undefined }),
            fields:provider?{}:fields,
            ...(provider?{siteAnswers:confirmedValues}:{}),
            resultBindingId:route==='site'?null:route||undefined,
            documentIds: docs.map((d) => d.id),
            expectedPriceCents: service.price,
            expectedRequiresQuote: !!service.requiresQuote,
            expectedPricingVersion: service.pricing?.version,
            expectedServiceUpdatedAt: service.catalogUpdatedAt,
            paymentMethod: method,
            payCurrency,
            idempotencyKey: key.current,
          }),
        });
        const order = mapOrder(d.order || d);
        await onCreated(order);
        if (order.billingMode!=='DIRECT'&&!requiresQuote && method === "CRYPTO" && cryptoEnabled) {
          const invoice = await api("/api/payments", {
            method: "POST",
            body: JSON.stringify({
              orderId: order.id,
              amountCents: order.amount,
              payCurrency,
              idempotencyKey: crypto.randomUUID(),
            }),
          });
          onPayment(
            toPayment(invoice.payment || invoice, order.amount, payCurrency),
          );
        }
      } else {
        if (!direct&&!requiresQuote && method === "WALLET" && balance < service.price)
          throw Error(
            "Votre solde est insuffisant. Rechargez votre portefeuille ou choisissez la crypto.",
          );
        const id = crypto.randomUUID();
        const order: Order = {
          id: "order-" + id,
          reference: String(Date.now()).slice(-6),
          serviceId: service.id,
          serviceTitle: service.title,
          customerName,
          customerEmail: structuredCustomer ? undefined : email,
          amount:direct?0:requiresQuote ? 0 : service.price,
          billingMode:direct?'DIRECT':'PREPAID',
          requiresQuote,
          quoteVersion: 0,
          pricingSnapshot: service.pricing ?? null,
          ...(service.id === "douane-suisse" ? { originalDocument: { status: "TO_SCHEDULE" as const, version: 0 } } : {}),
          documentDefinitions: service.documents.map((label, index) => ({ key: service.documentKeys?.[index] || label, label, required: service.documentRequired?.[index] !== false, type: service.documentTypes?.[index] || "document" })),
          status:direct?'PROCESSING':requiresQuote ? "AWAITING_QUOTE" : method === "WALLET" ? "PROCESSING" : "AWAITING_PAYMENT",
          createdAt: new Date().toISOString(),
          documents: docs,
          fields,
          userName: "Thomas Dubois",
          userId: "demo",
        };
        await onCreated(order);
        if (!direct && !requiresQuote && method === "CRYPTO")
          onPayment({
            id: "demo-" + order.id,
            amount: service.price,
            currency: payCurrency,
            status: "PENDING",
            createdAt: Date.now(),
          });
      }
    } catch (e) {
      const issue=serverErrorIssue((e as Error).message,knownFields);
      setServerIssue(issue);
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={resume?"Reprendre le dossier":"Nouveau dossier"}
      subtitle={service.title}
      onClose={()=>{if(!busy)onClose()}}
      wide
    >
      <div
        className="wizard-steps"
        aria-label={`Étape ${stepIndex + 1} sur ${visibleSteps.length}`}
        aria-live="polite"
      >
        {visibleSteps.map((item, i) => (
            <div key={item.id} className={stepIndex >= i ? "current" : ""}>
              <b>{stepIndex > i ? <Check size={14} /> : i + 1}</b>
              <span>{item.label}</span>
            </div>
        ))}
      </div>
      <KomiStepHelp service={service} step={step} />
      <form ref={formRef} onSubmit={submit} noValidate onChange={()=>{if(serverIssue)setServerIssue(null);}}>
        {step === 0 && (
          <div className="wizard-content">
            <h3>{isVehicleTransfer ? "Informations du véhicule et de l’acquéreur" : structuredCustomer ? "Informations du dossier" : "Parlons de votre client"}</h3>
            <p className="muted">
              {service.id === "douane-suisse" ? service.description : "Les informations permettent à notre équipe de préparer le dossier."}
            </p>
            {provider?.manualReview&&<p className="notice" role="status">{provider.manualReview}</p>}
            {provider&&<details className="web-review"><summary>Compléter à partir d’un message</summary>
              <p>Collez les informations complémentaires comme sur WhatsApp. Le site peut aussi vérifier les communes françaises et les codes postaux.</p>
              <label className="form-field">Informations complémentaires
                <textarea value={message} maxLength={5000} disabled={busy} onChange={event=>setMessage(event.target.value)} placeholder={'Ancien titulaire : particulier\nNouveau titulaire : société\nCotitulaire : aucun'}/>
              </label>
              <button type="button" className="button button-secondary" disabled={busy} onClick={assist}>Compléter et vérifier les communes</button>
            </details>}
            {prefill&&docs.length>0&&<div className="notice" role="status"><FileText size={17}/><div>
              <strong>{autoCount?autoCount+' champ(s) prérempli(s) à vérifier':'Vérifiez et complétez les informations'}</strong>
              <p>Les valeurs issues des pièces restent modifiables. Contrôlez les identités et la plaque avant validation.</p>
              {!!rebuilt.state.conflicts?.length&&<p>Des informations diffèrent entre les pièces. Vérifiez les champs laissés vides.</p>}
            </div></div>}

            <div className="form-grid">
              {provider&&supplierFields.map(f=><label key={f.key} className="form-field">
                {f.label.replace("AAAA-MM-JJ","JJ/MM/AAAA")} {f.required&&<span>*</span>}
                {f.type==='select'?<select {...fieldProps(f.key)} disabled={busy} required={f.required} value={f.value} onChange={event=>{
                   const next={...answers,[f.key]:event.target.value};
                   const visible=preparePresidentSiv({number:1,serviceId:service.id,serviceName:service.title,customerName:'',fields:source},next).fields;
                   setAnswers(Object.fromEntries(visible.filter(v=>Object.hasOwn(next,v.key)).map(v=>[v.key,next[v.key]])));
                }}>
                  <option value="">Choisir…</option>
                  {f.options?.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
                </select>:isDossierDate(f)?<DossierDateInput {...fieldProps(f.key)} field={f} disabled={busy} required={f.required} value={answers[f.key]??f.value} change={value=>setAnswers(old=>({...old,[f.key]:value}))}/>:<input {...fieldProps(f.key)} disabled={busy} required={f.required} type={f.type} maxLength={500}
                  value={answers[f.key]??f.value} placeholder={f.label}
                  onChange={event=>setAnswers({...answers,[f.key]:event.target.value})}/>}
                {fieldMessage(f.key)}
              </label>)}
              {!provider&&!structuredCustomer && <>
              <label className="form-field">
                Nom complet du client <span>*</span>
                <input
                  {...fieldProps(WIZARD_KEYS.customerName)}
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Prénom et nom"
                />
                {fieldMessage(WIZARD_KEYS.customerName)}
              </label>
              <label className="form-field">
                Adresse e-mail
                <input
                  {...fieldProps(WIZARD_KEYS.customerEmail)}
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="client@exemple.fr"
                />
                {fieldMessage(WIZARD_KEYS.customerEmail)}
              </label>
              </>}
              {!provider&&service.fields.map((f) => (
                <label key={f.key} className="form-field">
                  {f.label} {f.required && <span>*</span>}
                  {isDossierDate(f)?<DossierDateInput {...fieldProps(f.key)} field={f} required={f.required} value={fields[f.key]||""} change={value=>setFields({...fields,[f.key]:value})}/>:f.type === "textarea" ? (
                    <textarea
                      {...fieldProps(f.key)}
                      required={f.required}
                      value={fields[f.key] || ""}
                      onChange={(e) =>
                        setFields({ ...fields, [f.key]: e.target.value })
                      }
                      placeholder={f.label}
                    />
                  ) : f.type === "select" ? (
                    <select
                      {...fieldProps(f.key)}
                      required={f.required}
                      value={fields[f.key] || ""}
                      onChange={(e) =>
                        setFields({ ...fields, [f.key]: e.target.value })
                      }
                    >
                      <option value="">Sélectionner…</option>
                      {f.options?.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      {...fieldProps(f.key)}
                      required={f.required}
                      type={
                        f.type === "email"
                          ? "email"
                          : f.type === "number" ? "number" : "text"
                      }
                      inputMode={f.type === "number" ? "numeric" : undefined}
                      min={f.type === "number" ? 0 : undefined}
                      step={f.type === "number" ? 1 : undefined}
                      maxLength={isVehicleTransfer && ["buyerLastName", "buyerFirstName"].includes(f.key) ? 70 : isVehicleTransfer && f.key === "buyerBirthPlace" ? 200 : undefined}
                      max={(isVehicleTransfer && f.key === "buyerBirthDate") || (service.id === "acces-donnees-personnelles" && f.key === "birthDate") ? new Date().toISOString().slice(0, 10) : undefined}
                      autoComplete={isVehicleTransfer && f.key === "buyerLastName" ? "family-name" : isVehicleTransfer && f.key === "buyerFirstName" ? "given-name" : isVehicleTransfer && f.key === "buyerBirthDate" ? "bday" : undefined}
                      value={fields[f.key] || ""}
                      onChange={(e) =>
                        setFields({ ...fields, [f.key]: e.target.value })
                      }
                      placeholder={f.label}
                    />
                  )}
                  {fieldMessage(f.key)}
                </label>
              ))}
            </div>
            {problems.length>0&&<div className="notice" role="alert"><Info size={17}/><div>{problems.map(issue=><p key={issue}>{issue}</p>)}</div></div>}
          </div>
        )}
        {step === 1 && (
          <div className="wizard-content">
            <h3>Les pièces de votre dossier</h3>
            <p className="muted">
              {service.documentTypes?.length && service.documentTypes.every(type => type === "image") ? "Photos JPG ou PNG" : "PDF, JPG ou PNG"} · {live ? "10" : "2"} Mo maximum par document.
              {service.documentTypes?.includes("video") && " Vidéo MP4 ou MOV : 25 Mo maximum."}
            </p>
            {service.id === "remboursement-ameli" && <p className="muted">Attestation de droits obligatoire. Ne transmettez aucun mot de passe Ameli.</p>}
            {requiresQuote && <p className="muted">{service.documents.every((_, index) => service.documentRequired?.[index] === false) ? "Toutes les pièces jointes sont facultatives. Vous pouvez envoyer votre demande de devis sans document." : "Ajoutez les pièces marquées d’un astérisque pour faire étudier votre dossier. L’envoi de la demande de devis ne déclenche aucun paiement."}</p>}
            {prefill&&<div className="notice" role="status"><FileText size={17}/><div>
              <strong>{busy?'Envoi et lecture de la pièce…':'Lecture automatique des pièces'}</strong>
              <p>Ajoutez vos documents pour préremplir le dossier. Vous pourrez corriger les informations à l’étape suivante.</p>
            </div></div>}
            <div className="upload-list">
              {service.documents.map((label, i) => {
                const fieldKey = service.documentKeys?.[i] || label;
                const d = docs.find((d) => d.fieldKey === fieldKey)||docs.find(doc=>readings[doc.fieldKey]?.detectedKeys?.includes(fieldKey));
                const video = service.documentTypes?.[i] === "video";
                const image = service.documentTypes?.[i] === "image";
                return (
                  <label
                    className={"upload-zone " + (d ? "has-file" : "") + (fieldError(WIZARD_KEYS.document(fieldKey)) ? " wizard-upload-error" : "")}
                    key={label}
                    id={wizardFieldDomId(WIZARD_KEYS.document(fieldKey))}
                    tabIndex={-1}
                  >
                    {d ? <CheckCircle2 size={22} /> : <Upload size={22} />}
                    <div>
                      <strong>
                        {label}{" "}
                        {service.documentRequired?.[i] !== false ? <span>*</span> : <small> (facultatif)</small>}
                      </strong>
                      <p>
                        {d ? (d.fieldKey===fieldKey?'':'Détecté dans ')+d.name : "Cliquez pour sélectionner un document"}
                      </p>
                      {d&&readings[fieldKey]&&!video&&<small>
                        {readings[fieldKey].ocrStatus==='DONE'?'Lecture effectuée · à vérifier':'Saisie manuelle nécessaire · vous pouvez remplacer la pièce'}
                        {readings[fieldKey].warnings.slice(0,2).map(w=><span key={w}> · {w}</span>)}
                      </small>}
                    </div>
                    <span className="upload-action">
                      {d ? d.fieldKey===fieldKey?"Remplacer":"Ajouter séparément" : "Parcourir"}
                    </span>
                    {fieldMessage(WIZARD_KEYS.document(fieldKey))}
                    <input
                      type="file"
                      accept={video ? "video/mp4,video/quicktime,.mp4,.mov" : image ? ".pdf,image/jpeg,image/png,.jpg,.jpeg,.png" : ".pdf,.jpg,.jpeg,.png"}
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) upload(file, fieldKey);
                      }}
                    />
                  </label>
                );
              })}
            </div>
            <div className="notice">
              <LockKeyhole size={17} />
              <p>
                {live
                  ? "Seuls vous et l’équipe autorisée pouvez accéder aux pièces."
                  : "Mode démo : documents conservés uniquement dans ce navigateur. Utilisez des documents fictifs."}
              </p>
            </div>
          </div>
        )}
        {step === 2 && (
          <div className="wizard-content">
            <div className="order-summary">
              <div>
                <span>VOTRE PRESTATION</span>
                <h3>{service.title}</h3>
                <p>
                  {customerName} · {docs.length} document(s)
                </p>
              </div>
              <strong>{servicePrice(service)}</strong>
            </div>
            <div className="notice"><Wallet size={20}/><p>{direct?'Votre dossier passe directement en traitement, sans devis ni paiement demandé.':requiresQuote ? 'Après étude, vous recevrez un devis. Votre confirmation réservera le montant sur votre portefeuille.' : `Votre confirmation réserve ${euro(service.price)} sur votre solde. Le débit devient définitif à la livraison. Une annulation avant finalisation libère la réservation.`}</p></div>
            {!direct&&!requiresQuote&&<div className="order-wallet-summary"><span>Disponible : <strong>{euro(balance)}</strong></span>{balance<service.price&&<p>Il manque {euro(service.price-balance)}. Le dossier sera enregistré en attente de recharge. Contactez le support pour alimenter votre portefeuille.</p>}</div>}
            <div className="web-review">
              <h3>Vérifiez votre dossier</h3>
              <dl>{(provider?supplierFields.map(f=>({key:f.key,type:f.type,label:f.label,value:f.options?.find(o=>o.value===f.value)?.label||f.value})):service.fields.map(f=>({...f,value:fields[f.key]})))
                .filter(f=>f.value).map(f=><div key={f.key}><dt>{f.label}</dt><dd>{isDossierDate(f)?displayDate(f.value):f.value}</dd></div>)}</dl>
              {docs.length>0&&<p>{docs.length} pièce(s) jointe(s) · {docs.map(d=>d.name).join(' · ')}</p>}
              {live&&<div className="web-destination">
                <strong>Réception du résultat</strong>
                <p>Le motif et le justificatif disponible apparaîtront dans « Mes dossiers ».</p>
                {routes===null?<p role="status">Recherche de vos conversations WhatsApp…</p>:routes.length?<label className="form-field">
                  Envoi WhatsApp du résultat et des pièces
                  <select {...fieldProps(WIZARD_KEYS.route)} value={route} required onChange={event=>{setRoute(event.target.value);setConsent(false);}}>
                    {routes.length>1&&<option value="">Choisissez une conversation</option>}
                    {routes.map(r=><option key={r.id} value={r.id}>{r.label}</option>)}
                    <option value="site">Site uniquement</option>
                  </select>
                  {route&&route!=='site'&&<small>Les participants de cette conversation pourront consulter le justificatif.</small>}
                </label>:<p>{routeError?'Impossible de vérifier le groupe WhatsApp. Actualisez la page avant de déposer.':'Aucune conversation WhatsApp associée. Le résultat restera disponible sur le site.'}</p>}
              </div>}
            </div>
            <label className="consent">
              <input
                {...fieldProps(WIZARD_KEYS.consent)}
                type="checkbox"
                required
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                Je confirme l’exactitude des informations et être autorisé à
                transmettre les documents de ce client.
              </span>
            </label>
            {!live && (
              <div className="notice">
                <Info size={16} />
                <p>
                  Commande de démonstration. Aucun paiement réel ne sera débité.
                </p>
              </div>
            )}
          </div>
        )}
        <button type="button" className="button button-secondary pause-form" disabled={busy} onClick={pause}>Mettre en pause dans cet onglet</button>
        {summaryIssues.length>0&&<WizardErrorSummary issues={summaryIssues} onGoTo={(key)=>{
          if(step===2&&serverIssue&&key===serverIssue.key&&key!==null&&visibleSteps.some(item=>item.id===0)){
            setStep(0);setCheckedStep(0);pendingReveal.current=key;return;
          }
          const target=document.getElementById(wizardFieldDomId(key));
          if(target)revealWizardField(target.closest<HTMLElement>('label')??target);
        }}/>}
        <div className="modal-footer">
          <button
            type="button"
            className="button button-secondary"
            disabled={busy}
            onClick={() => {setConsent(false);if(stepIndex===0)onClose();else setStep(visibleSteps[stepIndex-1].id);}}
          >
            {stepIndex === 0 ? (
              "Fermer"
            ) : (
              <>
                <ArrowLeft size={15} /> Retour
              </>
            )}
          </button>
          <button
            type="submit"
            className="button button-primary"
            disabled={busy || (step === 2 && (!consent || (live&&(routes===null||routeError||(!route&&routes.length>0)))))}
          >
            {busy ? <LoaderCircle size={16} className="spin" /> : null}
            {step < 2
              ? "Continuer"
              : direct?'Envoyer le dossier':requiresQuote
                ? "Envoyer le dossier pour devis"
                : method === "WALLET"
                ? "Confirmer · " + euro(service.price)
                : cryptoEnabled ? "Créer le paiement" : "Envoyer le dossier"}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
function WizardErrorSummary({issues,onGoTo}:{issues:WizardIssue[];onGoTo:(key:string)=>void}){
  const first=issues.find(issue=>issue.key!==null);
  const general=issues.filter(issue=>issue.key===null);
  const count=new Set(issues.filter(issue=>issue.key!==null).map(issue=>issue.key)).size;
  return <div className="notice wizard-error-summary" role="alert" tabIndex={-1} id="wizard-error-summary">
    <Info size={17}/>
    <div>
      {count>0&&<strong>{first?<a href={'#'+wizardFieldDomId(first.key!)} onClick={event=>{event.preventDefault();onGoTo(first.key!);}}>{wizardErrorSummary(issues)}</a>:wizardErrorSummary(issues)}</strong>}
      {count===0&&<strong>{wizardErrorSummary(issues)}</strong>}
      {general.map(issue=><p key={issue.message}>{issue.message}</p>)}
      {count>0&&issues.filter(issue=>issue.key!==null&&issue.message!=='Ce champ est obligatoire.'&&!/^Ajoutez cette pièce/.test(issue.message)).map(issue=><p key={issue.key+'|'+issue.message}>{issue.label?<><b>{issue.label}</b> : </>:null}{issue.message}</p>)}
    </div>
  </div>;
}
function OrderDetail({
  services,onCorrected,order,
  live,
  cryptoEnabled = true,
  onClose,
  onUpdate,
  notify,
  onPay,
  onWalletPay,
  balance,
}: {
  services:Service[];
  onCorrected:()=>void;
  order: Order;
  live: boolean;
  cryptoEnabled?: boolean;
  onClose: () => void;
  onUpdate: (o: Order) => void;
  notify: (s: string, e?: boolean) => void;
  onPay: (o: Order) => void;
  onWalletPay: (o: Order) => Promise<void>;
  balance: number;
}) {
  const [correction,setCorrection]=useState(false);
  useEffect(()=>{
    if(!live||!order.summaryOnly)return;
    let cancelled=false;
    api("/api/orders/"+order.id).then(raw=>{
      if(!cancelled)onUpdate(mapOrder(raw.order||raw));
    }).catch(()=>{});
    return ()=>{cancelled=true;};
  },[live,order.id,order.summaryOnly,order.updatedAt,order.documentsCount]);
  const [response, setResponse] = useState(""),
    [docKey, setDocKey] = useState(
      order.documentDefinitions?.[0]?.key || "complement",
    ),
    [attachments, setAttachments] = useState<Attachment[]>([]),
    [busy, setBusy] = useState(false);
  async function reply(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (!response && !attachments.length)
        throw Error("Ajoutez un message ou un document.");
      if (live) {
        const d = await api("/api/orders/" + order.id, {
          method: "PATCH",
          body: JSON.stringify({
            note: response || "Les documents demandés ont été ajoutés.",
          }),
        });
        onUpdate(mapOrder(d.order || d));
      } else
        onUpdate({
          ...order,
          documents: [...order.documents, ...attachments],
          note: "Votre réponse a été envoyée : " + response,
          status: "PROCESSING",
        });
      setResponse("");
      setAttachments([]);
      notify("Votre réponse a été transmise à l’équipe.");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function attach(file: File) {
    setBusy(true);
    try {
      let d: Attachment;
      if (live) {
        const b = new FormData();
        b.append("file", file);
        b.append("orderId", order.id);
        b.append("serviceId", order.serviceId);
        b.append("fieldKey", docKey);
        const r = await api("/api/documents", { method: "POST", body: b });
        d = {
          id: (r.document || r).id,
          name: file.name,
          fieldKey: "complement",
        };
      } else d = await readAttachment(file, docKey, order.documentDefinitions?.find(def => def.key === docKey)?.type || "document");
      setAttachments((a) => [...a, d]);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  const receipts=order.deliverables?.filter(file=>file.fieldKey==='supplier_receipt')||[];
  const success=order.status==='COMPLETED'&&receipts.length>0;
  const latestProof=order.providerFeedback?.filter(file=>file.fieldKey==='provider_feedback').at(-1);
  const explanation=order.customerErrorExplanation;
  const [hybridText,setHybridText]=useState<string|null>(null);
  useEffect(()=>{
    setHybridText(null);
    if(!live||!explanation||explanation.kind==='waiting')return;
    let cancelled=false;
    api('/api/orders/'+order.id+'/error-explanation').then((data:{explanation?:{text?:string}|null})=>{if(!cancelled&&data?.explanation?.text)setHybridText(data.explanation.text);}).catch(()=>{});
    return ()=>{cancelled=true;};
  },[live,order.id,explanation?.text]);
  const explanationText=hybridText||explanation?.text||'';
  const failure=order.status==='ACTION_REQUIRED'&&!!(latestProof||order.note?.includes('Motif :')||(explanation&&explanation.kind!=='waiting'));
  function download(d: Attachment) {
    if (live) {
      const a = document.createElement("a");
      a.href = "/api/documents/" + d.id;
      a.download = d.name;
      a.click();
    } else if (d.data) saveDownload(d.name, d.data);
    else notify("Ce dossier d’exemple ne contient pas de pièce réelle.");
  }
  return (
    <Modal
      title={"Dossier #" + order.reference}
      subtitle={order.serviceTitle}
      onClose={onClose}
      wide
    >
      {order.walletReservation&&<div className="notice"><Wallet size={18}/><p>{order.walletReservation.status==='RESERVED'?`${euro(order.walletReservation.amountCents)} réservés sur votre solde. Débit définitif à la livraison.`:order.walletReservation.status==='CAPTURED'?`${euro(order.walletReservation.amountCents)} débités définitivement.`:'La réservation a été libérée.'}</p></div>}
      <div className="detail-status">
        <Status status={order.status} />
        <span>Créé le {dateFR(order.createdAt)}</span>
      </div>
      {live&&<OrderCorrection key={`correction-${order.id}`} order={order} services={services} notify={notify} onOpen={()=>setCorrection(true)} onDone={onCorrected}/>}
      <OrderQuote order={order} live={live} onUpdate={onUpdate} notify={notify} />
      <OriginalDocumentPanel key={`documents-${order.id}`} order={order} live={live} onUpdate={onUpdate} notify={notify} />
      <div className="detail-grid">
        <div>
          <small>CLIENT FINAL</small>
          <strong>{order.customerName}</strong>
          <span>{order.customerEmail || "—"}</span>
        </div>
        <div>
          <small>MONTANT DE LA PRESTATION</small>
          <strong>{orderPrice(order)}</strong>
          <span>Tarif partenaire</span>
        </div>
        {Object.entries(order.fields || {}).map(([k, v]) => (
          <div key={k}>
            <small>{k.replace(/([A-Z])/g, " $1").toUpperCase()}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {(success||failure||(explanation?.kind==='waiting'&&!success))&&<section className={'web-result'+(failure?' negative':'')} aria-live="polite">
        <strong>{success?'✅ Accusé positif':explanation&&!success?(explanation.kind==='refusal'?'❌ Accusé négatif':'⚠️ '+explanation.title):order.note?.includes('Vérification en cours')?'⚠️ Vérification en cours':'❌ Accusé négatif'}</strong>
        <span className="web-result-plate">{[order.fields.registration,order.customerName].filter(Boolean).join(' · ')}</span>
        <p>{success?'Votre démarche est terminée. Téléchargez et conservez votre justificatif.':
           explanationText&&!success?<span style={{whiteSpace:'pre-line'}}>{explanationText}</span>:order.note?.includes('Motif :')?order.note.slice(order.note.indexOf('Motif :')).split('\nPour transmettre')[0]:'Consultez la capture et les indications de votre équipe.'}</p>
        {failure&&latestProof&&live&&<a href={'/api/documents/'+latestProof.id+'?preview=1'} target="_blank" rel="noopener noreferrer">
          <img alt="Agrandir la capture du retour fournisseur" src={'/api/documents/'+latestProof.id+'?preview=1'}/>
        </a>}
        {(success?receipts:latestProof?[latestProof]:[]).map(file=><button type="button" className="button button-primary" key={file.id} onClick={()=>download(file)}>
          <Download size={16}/><span>{file.name}</span>
        </button>)}
      </section>}
      {order.note && !(failure&&order.note.includes('Motif :'))&&!(success&&order.note.startsWith('✅ Accusé positif'))&& (
        <div
          className={
            "order-note " +
            (order.status === "ACTION_REQUIRED" ? "warning-note" : "")
          }
        >
          <Info size={19} />
          <div>
            <strong>
              {order.status === "ACTION_REQUIRED"
                ? "Une action est nécessaire"
                : "Message de votre équipe"}
            </strong>
            <p style={{whiteSpace:'pre-line'}}>{order.note}</p>
          </div>
        </div>
      )}
      <h3 className="detail-section-title">
        Documents du dossier{" "}
        <span className="count-pill">{order.documents.length}</span>
      </h3>
      <div className="document-list">
        {order.documents.map((d) => (
          <button key={d.id} onClick={() => download(d)}>
            <FileText size={19} />
            <span>{d.name}</span>
            <Download size={16} />
          </button>
        ))}
        {!order.documents.length && (
          <p className="muted">
            Aucun document joint à ce dossier.
          </p>
        )}
      </div>
      {!!order.providerFeedback?.some(file=>!failure||file.id!==latestProof?.id)&&<details><summary>Historique des retours du fournisseur</summary><div className="document-list">{order.providerFeedback.filter(file=>!failure||file.id!==latestProof?.id).map(file=><button key={file.id} onClick={()=>download(file)}><FileText size={19}/><span>{file.name}</span><Download size={16}/></button>)}</div></details>}
      {order.status === "COMPLETED" && (!success||order.deliverables?.some(file=>file.fieldKey!=='supplier_receipt')) && (
        <div className="delivery-box">
          <span className="activity-icon mint">
            <FolderCheck size={22} />
          </span>
          <div>
            <strong>Votre dossier est terminé</strong>
            <p>
              {order.originalDocument?.status === "RETURNED" ? "Votre carte grise originale vous a été restituée." : order.deliverable
                ? "Votre livrable est prêt à être téléchargé."
                : "Le livrable sera accessible dès son ajout par votre équipe."}
            </p>
          </div>
          <div className="delivery-files">{(order.deliverables?.length?order.deliverables:order.deliverable?[order.deliverable]:[]).filter(file=>file.fieldKey!=='supplier_receipt').map(file=>(
            <button key={file.id}
              className="button button-primary"
              onClick={() => download(file)}
            >
              <Download size={16} /><span>{file.name}</span>
            </button>
          ))}</div>
        </div>
      )}
      {!correction&&(order.status === "ACTION_REQUIRED"||order.status==="PROCESSING") && (
        <form onSubmit={reply} className="response-form">
          <h3>Compléter mon dossier</h3>
          <p>Indiquez les informations à corriger. L’équipe les vérifiera sur ce dossier. Toute pièce jointe est transmise dès sa sélection.</p>
          <label className="form-field">
            Votre message
            <textarea
              value={response} maxLength={4000} disabled={busy}
              onChange={(e) => setResponse(e.target.value)}
              placeholder="Un message pour l’équipe…"
            />
          </label>
          {order.documentDefinitions && order.documentDefinitions.length > 0 && (
            <label className="form-field">
              Type de document
              <select
                value={docKey}
                onChange={(e) => setDocKey(e.target.value)}
              >
                {order.documentDefinitions.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(!order.documentDefinitions || order.documentDefinitions.length > 0) && <label className="button button-secondary upload-inline">
            <Upload size={16} /> Joindre un document
            <input
              type="file"
              accept={order.documentDefinitions?.find(def => def.key === docKey)?.type === "video" ? "video/mp4,video/quicktime,.mp4,.mov" : order.documentDefinitions?.find(def => def.key === docKey)?.type === "image" ? ".pdf,image/jpeg,image/png,.jpg,.jpeg,.png" : ".pdf,.png,.jpg,.jpeg"}
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) attach(file);
              }}
            />
          </label>}
          {attachments.map((d) => (
            <p className="attached-filename" key={d.id}>
              <Check size={14} />
              {d.name}
            </p>
          ))}
          <button
            className="button button-primary"
            disabled={busy}
            type="submit"
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Send size={15} />
            )}{" "}
            Envoyer le complément
          </button>
        </form>
      )}
      {order.status === "AWAITING_PAYMENT" && (
        <div className="modal-footer">
          <span className="muted">{balance<order.amount?`Il manque ${euro(order.amount-balance)}. Rechargez le solde ou contactez le support.`:`Votre confirmation réserve ${euro(order.amount)} jusqu’à la livraison.`}</span>
          {balance<order.amount?<a className="button button-primary" href="/wallet">Mon portefeuille <ArrowRight size={16}/></a>:<button className="button button-primary" disabled={busy} onClick={async()=>{setBusy(true);try{await onWalletPay(order);notify('Montant réservé. Le dossier est confirmé.');}catch(error){notify((error as Error).message,true);}finally{setBusy(false);}}}>Confirmer · {euro(order.amount)}</button>}
        </div>
      )}

    </Modal>
  );
}
function RechargeModal({
  live,
  cryptoEnabled = true,
  onClose,
  onPayment,
  notify,
}: {
  live: boolean;
  cryptoEnabled?: boolean;
  onClose: () => void;
  onPayment: (p: Payment) => void;
  notify: (s: string, e?: boolean) => void;
}) {
  const [amount, setAmount] = useState("250"),
    [currency, setCurrency] = useState("usdttrc20"),
    [busy, setBusy] = useState(false);
  const attempt = useRef<{ cents: number; currency: string; key: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (live && !cryptoEnabled) { notify(cryptoPaymentsPausedMessage,true); return; }
    setBusy(true);
    try {
      const cents = Math.round(Number(amount) * 100);
      if (!Number.isSafeInteger(cents) || cents < 1000 || cents > 1000000)
        throw Error("Choisissez un montant entre 10 et 10 000 €.");
      if (live) {
        if (attempt.current?.cents !== cents || attempt.current.currency !== currency)
          attempt.current = { cents, currency, key: crypto.randomUUID() };
        const d = await api("/api/payments", {
          method: "POST",
          body: JSON.stringify({
            amountCents: cents,
            payCurrency: currency,
            idempotencyKey: attempt.current.key,
          }),
        });
        onPayment(toPayment(d.payment || d, cents, currency));
      } else
        onPayment({
          id: "demo-topup-" + crypto.randomUUID(),
          amount: cents,
          currency,
          status: "PENDING",
          createdAt: Date.now(),
        });
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  if (live && !cryptoEnabled) return <Modal title="Rechargements suspendus" subtitle="Vos dossiers restent accessibles." onClose={onClose}><div className="notice" role="status"><Info size={18}/><p>{cryptoPaymentsPausedMessage}</p></div></Modal>;
  return (
    <Modal
      title="Recharger mon portefeuille"
      subtitle="Choisissez votre montant et votre réseau."
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <label className="form-field">
          Montant à créditer (€)
          <input
            type="number"
            inputMode="decimal"
            min="10"
            max="10000"
            step="0.01"
            required
            value={amount}
            disabled={busy}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <div className="quick-amounts">
          {[100, 250, 500, 1000].map((n) => (
            <button
              type="button"
              className={Number(amount) === n ? "selected" : ""}
              disabled={busy}
              key={n}
              onClick={() => setAmount(String(n))}
            >
              {n} €
            </button>
          ))}
        </div>
        <label className="form-field">
          Crypto & réseau
          <select
            value={currency}
            disabled={busy}
            onChange={(e) => setCurrency(e.target.value)}
          >
            <option value="usdttrc20">USDT · Tron (TRC20)</option>
            <option value="usdterc20">USDT · Ethereum (ERC20)</option>
            <option value="btc">Bitcoin · BTC</option>
            <option value="eth">Ethereum · ETH</option>
            <option value="sol">Solana · SOL</option>
          </select>
        </label>
        <div className="notice">
          <Info size={18} />
          <p>
            {live
              ? "Le montant crypto exact, l’adresse et le réseau seront affichés à l’étape suivante."
              : "Mode démo : vous pourrez simuler la confirmation sans envoyer de cryptomonnaie."}
          </p>
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="button button-secondary"
            onClick={onClose}
          >
            Annuler
          </button>
          <button className="button button-primary" disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : null}Continuer{" "}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
function PaymentModal({
  payment: p,
  live,
  cryptoEnabled = true,
  onClose,
  onDemoConfirm,
  notify,
}: {
  payment: Payment;
  live: boolean;
  cryptoEnabled?: boolean;
  onClose: () => void;
  onDemoConfirm: () => void;
  notify: (s: string, e?: boolean) => void;
}) {
  if (live && !cryptoEnabled && p.status !== 'CONFIRMED') return <Modal title="Paiements crypto suspendus" subtitle="Aucun nouveau paiement ne peut être initié." onClose={onClose}><div className="notice" role="status"><Info size={18}/><p>{cryptoPaymentsPausedMessage}</p></div></Modal>;
  return (
    <Modal
      title={
        p.status === "CONFIRMED" ? "Paiement confirmé" : "Votre paiement crypto"
      }
      subtitle={
        p.status === "CONFIRMED"
          ? "Votre espace partenaire est à jour."
          : euro(p.amount) + " · " + p.currency.toUpperCase()
      }
      onClose={onClose}
    >
      {p.status === "CONFIRMED" ? (
        <div className="payment-success">
          <span>
            <Check size={34} />
          </span>
          <h3>{live ? "Confirmation reçue" : "Simulation réussie"}</h3>
          <p>
            {live
              ? "Votre paiement a été confirmé par la passerelle."
              : "Aucun transfert de cryptomonnaie n’a eu lieu."}
          </p>
          <button
            className="button button-primary full-width"
            onClick={onClose}
          >
            Retour à mon espace
          </button>
        </div>
      ) : (
        <>
          <div className="payment-status">
            <span className="pending-dot" />
            {["EXPIRED", "FAILED"].includes(p.status)
              ? "Paiement expiré ou échoué"
              : "En attente de confirmation"}
            {!["EXPIRED", "FAILED"].includes(p.status) &&
              <span>{live ? "Actualisation automatique" : "Démonstration"}</span>}
          </div>
          {["EXPIRED", "FAILED"].includes(p.status) ? (
            <div className="demo-invoice">
              <Info size={32} />
              <h3>Ce paiement n’est plus actif</h3>
              <p>
                Aucun nouveau transfert ne doit être envoyé à cette adresse.
                Créez un nouveau paiement depuis votre portefeuille ou votre
                dossier.
              </p>
            </div>
          ) : live && p.address ? (
            <div className="crypto-invoice">
              <QRCodeSVG value={p.address} size={170} />
              <strong>
                {p.payAmount} {p.currency.toUpperCase()}
              </strong>
              <p>Envoyez uniquement sur le réseau sélectionné.</p>
              <div className="crypto-address">
                <code>{p.address}</code>
                <button
                  className="icon-button"
                  aria-label="Copier l’adresse"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(p.address!);
                      notify("Adresse copiée.");
                    } catch {
                      notify("Copiez l’adresse affichée.");
                    }
                  }}
                >
                  <Copy size={17} />
                </button>
              </div>
            </div>
          ) : live && p.url ? (
            <div className="crypto-invoice">
              <QRCodeSVG value={p.url} size={170} />
              <a
                href={p.url}
                className="button button-primary"
                target="_blank"
                rel="noopener noreferrer"
              >
                {p.provider === "PLISIO" ? "Payer sur Plisio" : "Ouvrir la facture sécurisée"} <ExternalLink size={16} />
              </a>
            </div>
          ) : live ? (
            <div className="demo-invoice">
              <LoaderCircle size={30} className="spin" />
              <h3>Préparation de votre facture</h3>
              <p>
                La passerelle prépare le paiement. Si cette étape persiste,
                contactez votre équipe avant de créer un autre paiement.
              </p>
            </div>
          ) : (
            <div className="demo-invoice">
              <span className="service-icon">
                <Wallet size={30} />
              </span>
              <h3>Testez le parcours de paiement</h3>
              <p>
                Cette simulation ne génère aucune adresse de dépôt. Le montant
                de <strong>{euro(p.amount)}</strong> sera ajouté au portefeuille
                de démonstration ou affecté au dossier.
              </p>
              <button
                className="button button-primary full-width"
                onClick={onDemoConfirm}
              >
                Simuler la confirmation <CheckCircle2 size={17} />
              </button>
            </div>
          )}
          <div className="notice">
            <ShieldCheck size={17} />
            <p>
              {live
                ? "Le crédit ou la validation du dossier se fait uniquement après confirmation serveur du paiement. Ne fermez pas votre facture avant d’avoir noté sa référence."
                : "Aucun paiement réel. Branchez NOWPayments pour activer les factures et QR codes de paiement."}
            </p>
          </div>
        </>
      )}
    </Modal>
  );
}
