import { useState, useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../store.jsx';
import { api } from '../api.js';
import { Spinner } from '../ui.jsx';

export function Login({ mode }) {
  const { user, login, register } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (user) nav(sessionStorage.getItem('after-login') || '/events', { replace: true }); }, [user]); // eslint-disable-line
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { mode === 'login' ? await login(f.email, f.password) : await register(f.name, f.email, f.password); }
    catch (x) { setErr(x.details?.[0]?.message || x.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <form className="card form" onSubmit={submit}>
        <h1>Event Tracker</h1>
        <p className="muted" style={{ textAlign: 'center' }}>Plan events. Control budgets. Track every payment.</p>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
          {mode === 'register' && <label className="field"><span>Full name</span><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" /></label>}
          <label className="field"><span>Email</span><input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" /></label>
          <label className="field"><span>Password</span><input type="password" required minLength={mode === 'register' ? 8 : 1} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />{mode === 'register' && <small>At least 8 characters</small>}</label>
        </div>
        {err && <div className="banner err" role="alert">{err}</div>}
        <button className="btn primary" style={{ width: '100%', marginTop: 12 }} disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <p style={{ textAlign: 'center', marginTop: 14 }}>{mode === 'login' ? <>New here? <Link to="/register">Create an account</Link></> : <>Already registered? <Link to="/login">Sign in</Link></>}</p>
      </form>
    </div>
  );
}

export function Invite() {
  const { token } = useParams();
  const { user, ready } = useAuth();
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { fetch(`/api/invites/${token}`).then(async (r) => { const j = await r.json(); r.ok ? setInfo(j) : setErr(j.error); }).catch(() => setErr('Could not load invitation')); }, [token]);
  if (!ready) return <Spinner />;
  const accept = async () => { try { const j = await api.post(`/api/invites/${token}/accept`); nav(`/events/${j.event_id}`); } catch (e) { setErr(e.message); } };
  return (
    <div className="auth">
      <div className="card">
        <h1>You're invited</h1>
        {err && <div className="banner err">{err}</div>}
        {info && <>
          <p style={{ textAlign: 'center' }}>You were invited to collaborate on <b>{info.event_name}</b> as <b>{info.role}</b>.</p>
          <p className="muted" style={{ textAlign: 'center' }}>Invitation for {info.email}</p>
          {user ? <button className="btn primary" style={{ width: '100%' }} onClick={accept}>Accept invitation</button>
            : <div className="row" style={{ justifyContent: 'center' }}>
                <Link className="btn primary" to="/register" onClick={() => sessionStorage.setItem('after-login', `/invite/${token}`)}>Create account</Link>
                <Link className="btn" to="/login" onClick={() => sessionStorage.setItem('after-login', `/invite/${token}`)}>Sign in</Link>
              </div>}
        </>}
      </div>
    </div>
  );
}
