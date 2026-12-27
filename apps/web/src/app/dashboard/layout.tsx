'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { LayoutDashboard, Megaphone, LogOut, Bell, Menu, X, CreditCard, Target, Globe } from 'lucide-react';
import styles from './dashboard.module.css';
import { DashboardUserContext, type DashboardUser } from './user-context';

type Notice = { id: string; title: string; message: string };
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<DashboardUser | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [showNotices, setShowNotices] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/me', { credentials: 'include', signal: controller.signal })
      .then(async res => {
        if (res.status === 401) { router.replace('/login'); return; }
        if (!res.ok) throw new Error('Workspace unavailable. Please refresh.');
        setUser((await res.json()).data);
      }).catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Workspace unavailable'); });
    return () => controller.abort();
  }, [router]);
  async function logout() {
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      if (!res.ok) throw new Error();
      router.replace('/login');
    } catch { setError('Sign out failed. Please try again.'); }
  }
  async function toggleNotices() {
    if (showNotices) { setShowNotices(false); return; }
    setShowNotices(true);
    try {
      const res = await fetch('/api/auth/notifications?limit=20', { credentials: 'include' });
      if (!res.ok) throw new Error();
      setNotices((await res.json()).data.items || []);
    } catch { setError('Unable to load notifications.'); }
  }
  const navItems = [
    { label: 'Overview', icon: LayoutDashboard, path: '/dashboard' },
    { label: 'Campaigns', icon: Megaphone, path: '/dashboard/campaigns' },
    { label: 'Websites', icon: Globe, path: '/dashboard/websites' },
    { label: 'Ad Units', icon: Target, path: '/dashboard/ad-units' },
    { label: 'Billing', icon: CreditCard, path: '/dashboard/billing' },
  ];
  if (!user) return <div className={styles.loaderContainer}>{error ? <p role="alert">{error}</p> : <div className={styles.loader} />}</div>;
  return <div className={styles.layout}>
    {sidebarOpen && <div className={styles.overlay} onClick={() => setSidebarOpen(false)} />}
    <aside className={styles.sidebar + ' ' + (sidebarOpen ? styles.sidebarOpen : '')}>
      <div className={styles.sidebarHeader}><div className={styles.logo}><div className={styles.logoIcon} /><span>ZynClick</span></div>
        <button className={styles.closeBtn} aria-label="Close menu" onClick={() => setSidebarOpen(false)}><X size={20} /></button></div>
      <nav className={styles.nav}><p className={styles.navSection}>MAIN MENU</p>
        {navItems.map(({ label, icon: Icon, path }) => <a key={path} href={path} onClick={() => setSidebarOpen(false)}
          className={styles.navItem + (pathname === path ? ' ' + styles.navItemActive : '')}><Icon size={18} className={styles.navIcon} /> <span>{label}</span></a>)}
      </nav>
      <div className={styles.sidebarFooter}><button className={styles.logoutBtn} onClick={() => void logout()}><LogOut size={18} /> Sign Out</button></div>
    </aside>
    <main className={styles.main}><header className={styles.header}>
      <button className={styles.menuBtn} aria-label="Open menu" onClick={() => setSidebarOpen(true)}><Menu size={24} /></button>
      <div className={styles.headerRight}><button className={styles.iconBtn} aria-label="Notifications" onClick={() => void toggleNotices()}><Bell size={20} /></button>
        <div className={styles.profile}><div className={styles.avatar}>{(user.name || user.email || 'U').charAt(0).toUpperCase()}</div>
          <div className={styles.profileInfo}><span className={styles.profileName}>{user.name || user.email}</span><span className={styles.profileRole}>{user.role}</span></div></div>
      </div></header>
      {error && <p role="alert">{error} <button onClick={() => setError('')}>Dismiss</button></p>}
      {showNotices && <section><h2>Notifications</h2>{notices.length ? notices.map(n => <p key={n.id}><strong>{n.title}</strong> {n.message}</p>) : <p>No notifications loaded.</p>}</section>}
      <div className={styles.content}><DashboardUserContext.Provider value={user}>{children}</DashboardUserContext.Provider></div>
    </main>
  </div>;
}
