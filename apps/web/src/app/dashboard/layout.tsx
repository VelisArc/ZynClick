'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { 
  LayoutDashboard, 
  Megaphone, 
  BarChart3, 
  Settings, 
  LogOut, 
  Bell,
  Search,
  Menu,
  X,
  CreditCard,
  Target
} from 'lucide-react';
import styles from './dashboard.module.css';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    // Authenticate with the backend using secure HttpOnly cookie
    const checkAuth = async () => {
      try {
        const res = await fetch('http://localhost:8080/api/auth/me', {
          credentials: 'include'
        });
        if (!res.ok) throw new Error('Unauthorized');
        const data = await res.json();
        setUser(data.data); // Assuming apiResponse wraps data in .data
      } catch (error) {
        router.push('/login');
      } finally {
        setLoading(false);
      }
    };
    checkAuth();
  }, [router]);

  const handleLogout = () => {
    // The backend should clear the cookie. For now, redirect.
    // We should ideally hit an /api/auth/logout endpoint, but we can just redirect.
    document.cookie = 'zynclick_token=; Max-Age=0; path=/;'; // fallback
    router.push('/login');
  };

  const navItems = [
    { label: 'Overview', icon: LayoutDashboard, path: '/dashboard' },
    { label: 'Campaigns', icon: Megaphone, path: '/dashboard/campaigns' },
    { label: 'Ad Units', icon: Target, path: '/dashboard/ad-units' },
    { label: 'Analytics', icon: BarChart3, path: '/dashboard/analytics' },
    { label: 'Billing', icon: CreditCard, path: '/dashboard/billing' },
    { label: 'Settings', icon: Settings, path: '/dashboard/settings' },
  ];

  if (loading) {
    return (
      <div className={styles.loaderContainer}>
        <div className={styles.loader}></div>
      </div>
    );
  }

  return (
    <div className={styles.layout}>
      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div className={styles.overlay} onClick={() => setSidebarOpen(false)}></div>
      )}

      {/* Sidebar */}
      <aside className={`${styles.sidebar} ${sidebarOpen ? styles.sidebarOpen : ''}`}>
        <div className={styles.sidebarHeader}>
          <div className={styles.logo}>
            <div className={styles.logoIcon}></div>
            <span>ZynClick</span>
          </div>
          <button className={styles.closeBtn} onClick={() => setSidebarOpen(false)}>
            <X size={20} />
          </button>
        </div>

        <nav className={styles.nav}>
          <p className={styles.navSection}>MAIN MENU</p>
          {navItems.map((item) => {
            const isActive = pathname === item.path;
            const Icon = item.icon;
            return (
              <a 
                key={item.path} 
                href={item.path} 
                className={`${styles.navItem} ${isActive ? styles.navItemActive : ''}`}
              >
                <Icon size={18} className={styles.navIcon} />
                <span>{item.label}</span>
                {isActive && <div className={styles.activeGlow}></div>}
              </a>
            );
          })}
        </nav>

        <div className={styles.sidebarFooter}>
          <button onClick={handleLogout} className={styles.logoutBtn}>
            <LogOut size={18} />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className={styles.main}>
        {/* Top Header */}
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <button className={styles.menuBtn} onClick={() => setSidebarOpen(true)}>
              <Menu size={24} />
            </button>
            <div className={styles.searchBar}>
              <Search size={16} className={styles.searchIcon} />
              <input type="text" placeholder="Search campaigns, ad units..." className={styles.searchInput} />
            </div>
          </div>
          
          <div className={styles.headerRight}>
            <button className={styles.iconBtn}>
              <Bell size={20} />
              <span className={styles.badge}>3</span>
            </button>
            <div className={styles.profile}>
              <div className={styles.avatar}>
                {((user as Record<string, unknown>)?.name as string)?.charAt(0) || ((user as Record<string, unknown>)?.email as string)?.charAt(0) || 'U'}
              </div>
              <div className={styles.profileInfo}>
                <span className={styles.profileName}>{((user as Record<string, unknown>)?.name as string) || 'User'}</span>
                <span className={styles.profileRole}>{((user as Record<string, unknown>)?.role as string) || 'Advertiser'}</span>
              </div>
            </div>
          </div>
        </header>

        {/* Dynamic Page Content */}
        <div className={styles.content}>
          {children}
        </div>
      </main>
    </div>
  );
}
