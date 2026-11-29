/* eslint-disable react-refresh/only-export-components -- this module is the route table, not a hot-reload boundary */
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter } from 'react-router';
import { RedirectIfAuthenticated, RequireAuth } from '../components/auth/route-guards';
import { AppShell } from '../components/layout/app-shell';
import { UtilityShell } from '../components/layout/utility-shell';
import { Spinner } from '../components/ui/spinner';

/**
 * Routes are split per page so the first paint only downloads the shell.
 * Tool routes are added at Stage 5 and Stage 6 from the shared catalogue.
 */
const HomePage = lazy(() =>
  import('../pages/home').then((module) => ({ default: module.HomePage })),
);
const DesignSystemPage = lazy(() =>
  import('../pages/design-system').then((module) => ({ default: module.DesignSystemPage })),
);
const SupabaseSetupPage = lazy(() =>
  import('../pages/setup-supabase').then((module) => ({ default: module.SupabaseSetupPage })),
);
const ToolsPage = lazy(() =>
  import('../pages/tools').then((module) => ({ default: module.ToolsPage })),
);
const CalculatorPage = lazy(() =>
  import('../pages/tools/calculator').then((module) => ({ default: module.CalculatorPage })),
);
const PercentageCalculatorPage = lazy(() =>
  import('../pages/tools/percentage-calculator').then((module) => ({
    default: module.PercentageCalculatorPage,
  })),
);
const UnitConverterPage = lazy(() =>
  import('../pages/tools/unit-converter').then((module) => ({
    default: module.UnitConverterPage,
  })),
);
const DateCalculatorPage = lazy(() =>
  import('../pages/tools/date-calculator').then((module) => ({
    default: module.DateCalculatorPage,
  })),
);
const InvoiceMakerPage = lazy(() =>
  import('../pages/tools/invoice-maker').then((module) => ({
    default: module.InvoiceMakerPage,
  })),
);
const QuotationMakerPage = lazy(() =>
  import('../pages/tools/quotation-maker').then((module) => ({
    default: module.QuotationMakerPage,
  })),
);
const WordCounterPage = lazy(() =>
  import('../pages/tools/word-counter').then((module) => ({ default: module.WordCounterPage })),
);
const TranslatorPage = lazy(() =>
  import('../pages/tools/translator').then((module) => ({ default: module.TranslatorPage })),
);
const AiToolPage = lazy(() =>
  import('../pages/tools/ai-tool').then((module) => ({ default: module.AiToolPage })),
);
const TextFormatterPage = lazy(() =>
  import('../pages/tools/text-formatter').then((module) => ({
    default: module.TextFormatterPage,
  })),
);
const RegisterPage = lazy(() =>
  import('../pages/auth/register').then((module) => ({ default: module.RegisterPage })),
);
const LoginPage = lazy(() =>
  import('../pages/auth/login').then((module) => ({ default: module.LoginPage })),
);
const ForgotPasswordPage = lazy(() =>
  import('../pages/auth/forgot-password').then((module) => ({
    default: module.ForgotPasswordPage,
  })),
);
const ResetPasswordPage = lazy(() =>
  import('../pages/auth/reset-password').then((module) => ({
    default: module.ResetPasswordPage,
  })),
);
const VerifyEmailPage = lazy(() =>
  import('../pages/auth/verify-email').then((module) => ({ default: module.VerifyEmailPage })),
);
const AuthCallbackPage = lazy(() =>
  import('../pages/auth/callback').then((module) => ({ default: module.AuthCallbackPage })),
);
const ReferralPage = lazy(() =>
  import('../pages/referral').then((module) => ({ default: module.ReferralDashboardPage })),
);
const DashboardPage = lazy(() =>
  import('../pages/dashboard').then((module) => ({ default: module.DashboardPage })),
);
const LegalDocumentPage = lazy(() =>
  import('../pages/legal/document').then((module) => ({ default: module.LegalDocumentPage })),
);
const ContactPage = lazy(() =>
  import('../pages/legal/contact').then((module) => ({ default: module.ContactPage })),
);
const StudioProjectsPage = lazy(() =>
  import('../pages/creative/projects').then((module) => ({ default: module.StudioProjectsPage })),
);
const StudioTemplatesPage = lazy(() =>
  import('../pages/creative/templates').then((module) => ({ default: module.StudioTemplatesPage })),
);
const StudioPage = lazy(() =>
  import('../pages/creative/studio').then((module) => ({ default: module.StudioPage })),
);
const VideoStudioPage = lazy(() =>
  import('../pages/creative/video').then((module) => ({ default: module.VideoStudioPage })),
);
const ProfilePage = lazy(() =>
  import('../pages/profile').then((module) => ({ default: module.ProfilePage })),
);
const WalletPage = lazy(() =>
  import('../pages/wallet').then((module) => ({ default: module.WalletPage })),
);
const NotFoundPage = lazy(() =>
  import('../pages/not-found').then((module) => ({ default: module.NotFoundPage })),
);
const AdminPage = lazy(() =>
  import('../pages/admin/admin-dashboard').then((module) => ({ default: module.AdminPage })),
);

function RouteFallback() {
  return (
    <div
      className="flex min-h-[50dvh] items-center justify-center"
      role="status"
      aria-live="polite"
    >
      <Spinner className="size-6 text-primary" label="Loading page" />
    </div>
  );
}

function withSuspense(element: ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>;
}

function withShell(Shell: typeof AppShell, element: ReactNode) {
  return <Shell>{withSuspense(element)}</Shell>;
}

/** Signed-out-only screens: register, sign in, password recovery request. */
function guest(element: ReactNode) {
  return <RedirectIfAuthenticated>{withSuspense(element)}</RedirectIfAuthenticated>;
}

/** Account screens. The guard renders a loading state until the session resolves. */
function protectedRoute(element: ReactNode) {
  return <RequireAuth>{withSuspense(element)}</RequireAuth>;
}

export const router = createBrowserRouter([
  { path: '/', element: withShell(AppShell, <HomePage />) },
  { path: '/design-system', element: withShell(UtilityShell, <DesignSystemPage />) },
  { path: '/setup/supabase', element: withShell(UtilityShell, <SupabaseSetupPage />) },

  // Ordinary tools. Free, anonymous and entirely client-side, so they sit
  // outside every auth guard and keep working while Supabase is unconfigured.
  { path: '/tools', element: withShell(UtilityShell, <ToolsPage />) },
  { path: '/tools/calculator', element: withShell(UtilityShell, <CalculatorPage />) },
  {
    path: '/tools/percentage-calculator',
    element: withShell(UtilityShell, <PercentageCalculatorPage />),
  },
  { path: '/tools/unit-converter', element: withShell(UtilityShell, <UnitConverterPage />) },
  { path: '/tools/date-calculator', element: withShell(UtilityShell, <DateCalculatorPage />) },
  { path: '/tools/invoice-maker', element: withShell(UtilityShell, <InvoiceMakerPage />) },
  { path: '/tools/quotation-maker', element: withShell(UtilityShell, <QuotationMakerPage />) },
  { path: '/tools/word-counter', element: withShell(UtilityShell, <WordCounterPage />) },
  { path: '/tools/text-formatter', element: withShell(UtilityShell, <TextFormatterPage />) },
  { path: '/tools/ai-writer', element: withShell(UtilityShell, <AiToolPage slug="ai-writer" />) },
  {
    path: '/tools/ad-generator',
    element: withShell(UtilityShell, <AiToolPage slug="ad-generator" />),
  },
  {
    path: '/tools/text-improver',
    element: withShell(UtilityShell, <AiToolPage slug="text-improver" />),
  },
  {
    path: '/tools/product-description',
    element: withShell(UtilityShell, <AiToolPage slug="product-description" />),
  },
  {
    path: '/tools/business-name-generator',
    element: withShell(UtilityShell, <AiToolPage slug="business-name-generator" />),
  },
  {
    path: '/tools/social-caption',
    element: withShell(UtilityShell, <AiToolPage slug="social-caption" />),
  },
  {
    path: '/tools/business-plan-assistant',
    element: withShell(UtilityShell, <AiToolPage slug="business-plan-assistant" />),
  },
  { path: '/tools/translator', element: withShell(UtilityShell, <TranslatorPage />) },

  { path: '/register', element: guest(<RegisterPage />) },
  { path: '/login', element: guest(<LoginPage />) },
  { path: '/forgot-password', element: guest(<ForgotPasswordPage />) },

  // Recovery and verification routes deliberately sit outside the guest guard:
  // opening a reset or confirmation link establishes a short-lived session, and
  // redirecting away from that session would break the flow.
  { path: '/verify-email', element: withSuspense(<VerifyEmailPage />) },
  { path: '/auth/reset-password', element: withSuspense(<ResetPasswordPage />) },
  { path: '/reset-password', element: withSuspense(<ResetPasswordPage />) },
  { path: '/auth/callback', element: withSuspense(<AuthCallbackPage />) },

  { path: '/dashboard', element: protectedRoute(<DashboardPage />) },
  { path: '/referral', element: protectedRoute(<ReferralPage />) },
  { path: '/profile', element: protectedRoute(<ProfilePage />) },
  { path: '/wallet', element: protectedRoute(<WalletPage />) },

  // Creative Studio. Local-first and account-free: the editor writes to this
  // browser only, so it sits outside the auth guard like the ordinary tools.
  { path: '/studio', element: withShell(UtilityShell, <StudioProjectsPage />) },
  { path: '/studio/templates', element: withShell(UtilityShell, <StudioTemplatesPage />) },
  // Video Studio owns its own chrome, so it renders without the marketing shell.
  { path: '/studio/video', element: withSuspense(<VideoStudioPage />) },
  // The editor owns its chrome, so it renders without the marketing shell.
  { path: '/studio/:projectId', element: withSuspense(<StudioPage />) },

  { path: '/legal/:document', element: withShell(UtilityShell, <LegalDocumentPage />) },
  { path: '/contact', element: withShell(UtilityShell, <ContactPage />) },

  // Admin dashboard. The route guard only requires a signed-in session; admin
  // authorization is enforced by the server on every /api/v1/admin call, so an
  // ordinary user who reaches these URLs sees an "admin access required" state
  // and the API rejects their requests with 403.
  { path: '/admin', element: protectedRoute(<AdminPage section="overview" />) },
  { path: '/admin/users', element: protectedRoute(<AdminPage section="users" />) },
  { path: '/admin/wallets', element: protectedRoute(<AdminPage section="wallets" />) },
  { path: '/admin/payments', element: protectedRoute(<AdminPage section="payments" />) },
  { path: '/admin/referrals', element: protectedRoute(<AdminPage section="referrals" />) },
  { path: '/admin/tools', element: protectedRoute(<AdminPage section="tools" />) },
  { path: '/admin/ai', element: protectedRoute(<AdminPage section="ai" />) },
  { path: '/admin/templates', element: protectedRoute(<AdminPage section="templates" />) },
  { path: '/admin/media', element: protectedRoute(<AdminPage section="media" />) },
  { path: '/admin/email', element: protectedRoute(<AdminPage section="email" />) },
  { path: '/admin/settings', element: protectedRoute(<AdminPage section="settings" />) },
  { path: '/admin/audit', element: protectedRoute(<AdminPage section="audit" />) },

  { path: '*', element: withShell(UtilityShell, <NotFoundPage />) },
]);
