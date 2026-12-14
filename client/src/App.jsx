import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth, EventProvider } from './store.jsx';
import { Spinner } from './ui.jsx';
import Layout from './Layout.jsx';
import { Login, Invite } from './pages/Auth.jsx';
import Events from './pages/Events.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Activities from './pages/Activities.jsx';
import ActivityDetail from './pages/ActivityDetail.jsx';
import Budget from './pages/Budget.jsx';
import Expenses from './pages/Expenses.jsx';
import Payments from './pages/Payments.jsx';
import Vendors from './pages/Vendors.jsx';
import Tasks from './pages/Tasks.jsx';
import Team from './pages/Team.jsx';
import CalendarPage from './pages/Calendar.jsx';
import Analytics from './pages/Analytics.jsx';
import Documents from './pages/Documents.jsx';
import Notifications from './pages/Notifications.jsx';
import Settings from './pages/Settings.jsx';

function Protected({ children }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <Spinner />;
  if (!user) {
    if (loc.pathname !== '/login') sessionStorage.setItem('after-login', loc.pathname + loc.search);
    return <Navigate to="/login" replace />;
  }
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login mode="login" />} />
      <Route path="/register" element={<Login mode="register" />} />
      <Route path="/invite/:token" element={<Invite />} />
      <Route element={<Protected><Layout /></Protected>}>
        <Route path="/" element={<Navigate to="/events" replace />} />
        <Route path="/events" element={<Events />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/events/:eid" element={<EventProvider><EventRoutes /></EventProvider>}>
          <Route index element={<Dashboard />} />
          <Route path="activities" element={<Activities />} />
          <Route path="activities/:aid" element={<ActivityDetail />} />
          <Route path="budget" element={<Budget />} />
          <Route path="expenses" element={<Expenses />} />
          <Route path="payments" element={<Payments />} />
          <Route path="vendors" element={<Vendors />} />
          <Route path="tasks" element={<Tasks />} />
          <Route path="team" element={<Team />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="documents" element={<Documents />} />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

import { Outlet } from 'react-router-dom';
const EventRoutes = () => <Outlet />;
