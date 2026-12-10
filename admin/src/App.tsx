import { HashRouter, NavLink, Navigate, Outlet, Route, Routes } from 'react-router-dom';

import { AuthProvider, useAuth } from './auth';
import { areaLabel, homeFor, navFor } from './lib/access';
import { Audit } from './pages/Audit';
import { AiConfig } from './pages/AiConfig';
import { Dashboard } from './pages/Dashboard';
import { Feedback } from './pages/Feedback';
import { Flags } from './pages/Flags';
import { Login } from './pages/Login';
import { Planting } from './pages/Planting';
import { Queue } from './pages/Queue';
import { Report } from './pages/Report';
import { Redemptions } from './pages/Redemptions';
import { TreeDossier } from './pages/TreeDossier';
import { Trees } from './pages/Trees';
import { Users } from './pages/Users';
import { Spinner, ToastProvider } from './ui';

function Shell() {
  const { state, signOut } = useAuth();
  if (state.status !== 'signedIn') return null;

  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="side">
        <div className="brand">Dhara <span>{areaLabel(state.role)}</span></div>
        <nav aria-label="Main">
          <ul>
            {navFor(state.role).map((n) => (
              <li key={n.to}>
                <NavLink to={n.to} className={({ isActive }) => (isActive ? 'nav nav-on' : 'nav')}>
                  {n.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-foot">
          <div className="muted small" title={state.user.email}>{state.user.email}</div>
          <button type="button" className="btn btn-small" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </aside>
      <main id="main" className="main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}

function Gate() {
  const { state } = useAuth();

  if (state.status === 'loading') {
    return (
      <div className="boot">
        <Spinner label="Checking your session" />
      </div>
    );
  }
  if (state.status === 'signedOut') return <Login message={state.message} />;

  const home = homeFor(state.role);

  // An NGO account gets the planting console and nothing else. The admin
  // routes are not registered for it at all, so no page it cannot use is ever
  // mounted and no /admin/ call is made on its behalf; every other path falls
  // through to the redirect. The server refuses it regardless.
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to={home} replace />} />
        <Route path="/planting" element={<Planting />} />
        {state.role === 'admin' && (
          <>
            <Route path="/queue" element={<Queue />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/report" element={<Report />} />
            <Route path="/users" element={<Users />} />
            <Route path="/trees" element={<Trees />} />
            {/* Not in the sidebar: one tree's record is reached by drilling in
                from the queue or a table, never browsed to on its own. */}
            <Route path="/trees/:treeId" element={<TreeDossier />} />
            <Route path="/feedback" element={<Feedback />} />
            <Route path="/flags" element={<Flags />} />
            <Route path="/redemptions" element={<Redemptions />} />
            <Route path="/ai" element={<AiConfig />} />
            <Route path="/audit" element={<Audit />} />
          </>
        )}
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    // Hash routing: the site is a static bundle, so deep links must not depend
    // on the host rewriting unknown paths back to index.html.
    <HashRouter>
      <AuthProvider>
        <ToastProvider>
          <Gate />
        </ToastProvider>
      </AuthProvider>
    </HashRouter>
  );
}
