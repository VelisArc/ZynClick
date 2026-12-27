'use client';

import { useEffect, useState } from 'react';
import styles from './billing.module.css';

type Transaction = { id: string; type: string; amount: number; currency: string; status: string; created_at: string; notes?: string | null };
type Summary = { current_balance: number; withdrawable_balance: number; ad_credit_balance: number };

export default function BillingPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch('/api/payments/summary', { credentials: 'include', signal: controller.signal }),
      fetch('/api/payments/transactions?page=' + page + '&limit=20', { credentials: 'include', signal: controller.signal }),
    ]).then(async ([a, b]) => {
      if (!a.ok || !b.ok) throw new Error('Unable to load billing data.');
      const [s, t] = await Promise.all([a.json(), b.json()]);
      setSummary(s.data);
      setTransactions(t.data.transactions || []);
      setTotal(t.data.total || 0);
    }).catch((e: unknown) => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load billing data.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page]);
  return <div className={styles.container}>
    <h1 className={styles.title}>Billing &amp; Payments</h1>
    {loading && <p>Loading billing data…</p>}
    {error && <p role="alert">{error}</p>}
    {summary && !error && <section className={styles.balanceCard}>
      <h2>Wallet balance</h2>
      <p>Spendable balance: {Number(summary.current_balance).toFixed(2)}</p>
      <p>Withdrawable: {Number(summary.withdrawable_balance).toFixed(2)}</p>
      <p>Ad credits: {Number(summary.ad_credit_balance).toFixed(2)}</p>
    </section>}
    <h2>Transaction history</h2>
    {!loading && !error && transactions.length === 0 && <p>No transactions yet.</p>}
    <ul>{transactions.map(t => <li key={t.id}>{new Date(t.created_at).toLocaleDateString()} · {t.type} · {t.currency} {Number(t.amount).toFixed(2)} · {t.status}</li>)}</ul>
    <button disabled={page <= 1 || loading} onClick={() => { setLoading(true); setError(''); setPage(p => p - 1); }}>Previous</button>{' '}
    <button disabled={page * 20 >= total || loading} onClick={() => { setLoading(true); setError(''); setPage(p => p + 1); }}>Next</button>
  </div>;
}
