import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { AuthProvider, useAuthContext } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { useAuth } from './hooks/useAuth';
import { LoginScreen } from './components/auth/LoginScreen';
import { CompleteProfileGate, EmailVerificationGate, requiresEmailVerification } from './components/auth/AuthGates';
import { LandingPage } from './pages/LandingPage';

const TodayView = lazy(() =>
  import('./pages/TodayView').then((m) => ({ default: m.TodayView }))
);
const CaregiverDashboard = lazy(() =>
  import('./pages/CaregiverDashboard').then((m) => ({ default: m.CaregiverDashboard }))
);

function LoadingScreen() {
  return (
    <main
      role="main"
      className="min-h-screen bg-canvas flex items-center justify-center p-6"
    >
      <div
        role="status"
        aria-live="polite"
        className="text-center text-ink-secondary text-lg font-medium"
      >
        Loading MediMate…
      </div>
    </main>
  );
}

export function RequireAuth({
  children,
  requiredRole,
}: {
  children: ReactNode;
  requiredRole?: 'elderly' | 'caregiver';
}) {
  const { firebaseUser, isLoading, userProfile, isDemo } = useAuthContext();
  const location = useLocation();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (!firebaseUser) {
    try {
      const searchParams = new URLSearchParams(location.search);
      const code = searchParams.get('code') || searchParams.get('invite');
      if (code) {
        sessionStorage.setItem('medimate_pending_invite_code', code);
      }
    } catch {
      // Ignore storage errors
    }
    return <Navigate to="/login" replace />;
  }
  if (!isDemo && requiresEmailVerification(firebaseUser)) {
    return <Navigate to="/verify-email" replace />;
  }
  if (!isDemo && userProfile?.username === '') {
    return <Navigate to="/complete-profile" replace />;
  }
  if (requiredRole && !isDemo) {
    if (!userProfile?.role) {
      return <Navigate to="/login" replace />;
    }
    if (userProfile.role !== 'dual' && userProfile.role !== requiredRole) {
      return (
        <Navigate
          to={userProfile.role === 'caregiver' ? '/app/caregiver' : '/app/today'}
          replace
        />
      );
    }
  }

  return <>{children}</>;
}

function LandingRoute() {
  const { firebaseUser, userProfile, isDemo, isLoading } = useAuthContext();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (firebaseUser) {
    if (!isDemo && !userProfile?.role) {
      return <Navigate to="/login" replace />;
    }
    if (userProfile?.role === 'caregiver') {
      return <Navigate to="/app/caregiver" replace />;
    }
    return <Navigate to="/app/today" replace />;
  }

  return <LandingPage />;
}

function LoginRoute() {
  const { firebaseUser, userProfile, isLoading } = useAuthContext();

  if (isLoading) return <LoadingScreen />;
  if (firebaseUser) {
    // Only redirect if user has an existing profile with a role in Firestore.
    // When a user signs in with Google for the first time, keep LoginScreen mounted
    // so role selection and confirmation can complete profile creation.
    if (userProfile?.role) {
      return <Navigate to={userProfile.role === 'caregiver' ? '/app/caregiver' : '/app/today'} replace />;
    }
    return <LoginScreen />;
  }

  return <LoginScreen />;
}

function JoinRoute() {
  const [searchParams] = useSearchParams();
  const code = searchParams.get('code') || searchParams.get('invite') || '';
  if (code) {
    try {
      sessionStorage.setItem('medimate_pending_invite_code', code);
    } catch {
      // Ignore storage errors
    }
  }
  const target = code ? `/app/caregiver?code=${encodeURIComponent(code)}` : '/app/caregiver';
  return <Navigate to={target} replace />;
}

export function AppRoutes() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <Routes>
        <Route path="/" element={<LandingRoute />} />
        <Route path="/welcome" element={<LandingPage />} />
        <Route path="/join" element={<JoinRoute />} />
        <Route path="/login" element={<LoginRoute />} />
        <Route path="/verify-email" element={<EmailVerificationGate />} />
        <Route path="/complete-profile" element={<CompleteProfileGate />} />
        <Route
          path="/app/today"
          element={
            <RequireAuth requiredRole="elderly">
              <TodayView />
            </RequireAuth>
          }
        />
        <Route
          path="/app/caregiver"
          element={
            <RequireAuth requiredRole="caregiver">
              <CaregiverDashboard />
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  const authValue = useAuth();

  return (
    <ThemeProvider>
      <AuthProvider value={authValue}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
