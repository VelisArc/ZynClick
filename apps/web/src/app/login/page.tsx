'use client';

import { useState } from 'react';
import { Mail, Lock, ArrowRight, ShieldCheck, Loader2 } from 'lucide-react';
import styles from './login.module.css';

export default function LoginPage() {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);

        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                // Crucial for secure cookies
                credentials: 'include',
                body: JSON.stringify({ email, password, api_key: apiKey.trim() || undefined }),
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data.message || 'Authentication failed');
            }

            // Successfully logged in via secure cookie!
            window.location.href = '/dashboard';
        } catch (err: unknown) {
            setError((err instanceof Error ? err.message : String(err)) || 'An unexpected error occurred');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className={styles.container}>
            {/* Ambient Background Orbs */}
            <div className={styles.orbPrimary}></div>
            <div className={styles.orbSecondary}></div>

            <main className={styles.glassCard}>
                <div className={styles.cardHeader}>
                    <div className={styles.logoWrapper}>
                        <ShieldCheck className={styles.logoIcon} />
                    </div>
                    <h1 className={styles.title}>Welcome back</h1>
                    <p className={styles.subtitle}>Enter your credentials to access the ZynClick Network workspace.</p>
                </div>

                <form onSubmit={handleSubmit} className={styles.form}>
                    {error && (
                        <div className={styles.errorBanner}>
                            {error}
                        </div>
                    )}

                    <div className={styles.inputGroup}>
                        <label htmlFor="email" className={styles.label}>Email Address</label>
                        <div className={styles.inputWrapper}>
                            <Mail className={styles.inputIcon} />
                            <input
                                id="email"
                                type="email"
                                placeholder="you@company.com"
                                className={styles.input}
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                required
                            />
                        </div>
                    </div>

                    <div className={styles.inputGroup}>
                        <label htmlFor="password" className={styles.label}>Password</label>
                        <div className={styles.inputWrapper}>
                            <Lock className={styles.inputIcon} />
                            <input
                                id="password"
                                type="password"
                                placeholder="••••••••"
                                className={styles.input}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                required
                            />
                        </div>
                    </div>

                    <label>Two-step API key (if enabled)
                        <input className={styles.input} type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} autoComplete="off" />
                    </label>
                    <button 
                        type="submit" 
                        className={styles.submitBtn} 
                        disabled={loading || !email || !password}
                    >
                        {loading ? (
                            <Loader2 className={styles.spinIcon} />
                        ) : (
                            <>
                                <span>Sign In securely</span>
                                <ArrowRight className={styles.arrowIcon} />
                            </>
                        )}
                    </button>
                </form>

                <div className={styles.footer}>
                    <p>Don&apos;t have an account? <a href="/register" className={styles.link}>Request access</a></p>
                </div>
            </main>
        </div>
    );
}
