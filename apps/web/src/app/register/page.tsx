'use client';

import { useState } from 'react';
import styles from '../login/login.module.css';

export default function RegisterPage() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const res = await fetch('/api/auth/register', { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: form.get('name'), email: form.get('email'), password: form.get('password'),
          accept_terms: form.get('terms') === 'on', accept_privacy: form.get('privacy') === 'on',
          accept_cookie_policy: form.get('cookies') === 'on' }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Registration failed');
      window.location.href = '/dashboard';
    } catch (e) { setError(e instanceof Error ? e.message : 'Registration failed'); }
    finally { setBusy(false); }
  }
  return <main className={styles.container}><section className={styles.glassCard}>
    <h1 className={styles.title}>Create publisher account</h1>
    <form className={styles.form} onSubmit={submit}>
      {error && <p role="alert">{error}</p>}
      <label>Name <input className={styles.input} name="name" required minLength={2} maxLength={80} /></label>
      <label>Email <input className={styles.input} name="email" type="email" required /></label>
      <label>Password <input className={styles.input} name="password" type="password" required minLength={8} autoComplete="new-password" /></label>
      <label><input name="terms" type="checkbox" required /> I accept the terms</label>
      <label><input name="privacy" type="checkbox" required /> I accept the privacy policy</label>
      <label><input name="cookies" type="checkbox" required /> I accept the cookie policy</label>
      <button className={styles.submitBtn} disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
    </form><a href="/login">Back to login</a>
  </section></main>;
}
