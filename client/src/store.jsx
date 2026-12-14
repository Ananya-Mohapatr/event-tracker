import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { api, refresh, setToken, setAuthLostHandler, flushQueue } from './api.js';
import { useFetch, Spinner, ErrorBox } from './ui.jsx';
import { clearAll } from './offline.js';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ user: null, ready: false });
  useEffect(() => {
    setAuthLostHandler(() => setState({ user: null, ready: true }));
    refresh().then((j) => setState({ user: j.user, ready: true })).catch(() => setState({ user: null, ready: true }));
  }, []);
  const login = async (email, password) => { const j = await api.post('/api/auth/login', { email, password }); setToken(j.access_token); setState({ user: j.user, ready: true }); };
  const register = async (name, email, password) => { const j = await api.post('/api/auth/register', { name, email, password }); setToken(j.access_token); setState({ user: j.user, ready: true }); };
  const logout = async () => { try { await api.post('/api/auth/logout'); } catch { /* offline */ } setToken(null); await clearAll(); setState({ user: null, ready: true }); };
  useEffect(() => {
    if (!state.user) return;
    const go = () => flushQueue();
    window.addEventListener('online', go);
    go();
    const t = setInterval(go, 30000);
    return () => { window.removeEventListener('online', go); clearInterval(t); };
  }, [state.user]);
  return <AuthCtx.Provider value={{ ...state, login, register, logout }}>{children}</AuthCtx.Provider>;
}

const ThemeCtx = createContext(null);
export const useTheme = () => useContext(ThemeCtx);
export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('theme', theme); }, [theme]);
  return <ThemeCtx.Provider value={{ theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) }}>{children}</ThemeCtx.Provider>;
}

const EventCtx = createContext(null);
export const useEvent = () => useContext(EventCtx);
export function EventProvider({ children }) {
  const { eid } = useParams();
  const res = useFetch(`/api/events/${eid}`, [eid]);
  if (res.loading && !res.data) return <Spinner />;
  if (res.error && !res.data) return <ErrorBox error={res.error} onRetry={res.reload} />;
  const d = res.data;
  const isAdmin = d.member.role === 'admin';
  const value = {
    eid: Number(eid), ev: d.event, member: d.member, settings: d.settings, summary: d.summary, daysRemaining: d.days_remaining, suggestedStatus: d.suggested_status,
    isAdmin, perms: d.member.permissions, fin: isAdmin || !!d.member.permissions.viewFinancials,
    canReports: isAdmin || (d.member.permissions.viewReports && d.member.permissions.viewFinancials),
    cur: d.event.currency, colors: d.settings.colors, reload: res.reload,
  };
  return <EventCtx.Provider value={value}>{children}</EventCtx.Provider>;
}
