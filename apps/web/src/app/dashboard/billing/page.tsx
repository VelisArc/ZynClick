'use client';

import { useState, useEffect } from 'react';
import { CreditCard, Wallet, ArrowUpRight, ArrowDownRight, History, Download, Plus, Loader2 } from 'lucide-react';
import styles from './billing.module.css';

interface Transaction {
  id: string;
  type: string;
  amount: number;
  status: string;
  created_at: string;
  description: string;
}

export default function BillingPage() {
  const [balance, setBalance] = useState<number | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // In a real app, we'd fetch from /api/payments/transactions and /api/publishers/me
    // For this port, we simulate the fetch delay to show the skeleton loader
    const fetchBillingData = async () => {
      setLoading(true);
      try {
        const res = await fetch('http://localhost:8080/api/auth/me', { credentials: 'include' });
        if (res.ok) {
          const json = await res.json();
          setBalance(json.data?.wallet_balance || 12450.50); // fallback mock for showcase
        }
        
        // Mock transactions for UI showcase of the radical port
        setTimeout(() => {
          setTransactions([
            { id: 'txn_1', type: 'DEPOSIT', amount: 5000.00, status: 'SUCCESS', created_at: new Date().toISOString(), description: 'Razorpay Deposit' },
            { id: 'txn_2', type: 'WITHDRAWAL', amount: -1250.00, status: 'SUCCESS', created_at: new Date(Date.now() - 86400000).toISOString(), description: 'Cashfree Payout' },
            { id: 'txn_3', type: 'FEE', amount: -25.00, status: 'SUCCESS', created_at: new Date(Date.now() - 172800000).toISOString(), description: 'Platform Maintenance Fee' },
          ]);
          setLoading(false);
        }, 600);
      } catch (err) {
        console.error(err);
        setLoading(false);
      }
    };
    fetchBillingData();
  }, []);

  const formatCurrency = (num: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(num || 0);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Billing & Payments</h1>
          <p className={styles.subtitle}>Manage your wallet balance, deposits, and withdrawal history.</p>
        </div>
        <div className={styles.headerActions}>
          <button className={styles.secondaryBtn}>
            <Download size={16} />
            <span>Download Invoice</span>
          </button>
          <button className={styles.primaryBtn}>
            <Plus size={16} />
            <span>Add Funds</span>
          </button>
        </div>
      </div>

      <div className={styles.topSection}>
        {/* Wallet Balance Card */}
        <div className={styles.balanceCard}>
          <div className={styles.balanceHeader}>
            <div className={styles.walletIcon}>
              <Wallet size={24} />
            </div>
            <span className={styles.balanceLabel}>Available Balance</span>
          </div>
          <div className={styles.balanceBody}>
            {loading ? (
              <div className={styles.skeletonAmount}></div>
            ) : (
              <h2 className={styles.amount}>{formatCurrency(balance || 0)}</h2>
            )}
            <p className={styles.balanceDesc}>Available for immediate campaign deployment.</p>
          </div>
          
          <div className={styles.balanceFooter}>
            <button className={styles.withdrawBtn}>Request Payout</button>
          </div>
          {/* Glassmorphic orb background */}
          <div className={styles.cardOrb}></div>
        </div>

        {/* Quick Payment Methods */}
        <div className={styles.methodsCard}>
          <h3 className={styles.cardTitle}>Payment Methods</h3>
          <div className={styles.methodsList}>
            <div className={styles.methodItem}>
              <div className={styles.methodIcon}><CreditCard size={18} /></div>
              <div className={styles.methodInfo}>
                <p className={styles.methodName}>Visa ending in 4242</p>
                <p className={styles.methodExpiry}>Expires 12/26</p>
              </div>
              <span className={styles.defaultBadge}>Default</span>
            </div>
          </div>
          <button className={styles.addMethodBtn}>+ Add new payment method</button>
        </div>
      </div>

      {/* Transaction History */}
      <div className={styles.historySection}>
        <div className={styles.historyHeader}>
          <h3 className={styles.cardTitle}>Recent Transactions</h3>
          <button className={styles.viewAllBtn}>View All <History size={14} /></button>
        </div>
        
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Transaction Details</th>
                <th>Date</th>
                <th>Status</th>
                <th className={styles.amountHeader}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={4} className={styles.emptyState}>
                    <Loader2 className={styles.spinIcon} />
                  </td>
                </tr>
              ) : (
                transactions.map((txn) => {
                  const isPositive = txn.amount > 0;
                  return (
                    <tr key={txn.id}>
                      <td>
                        <div className={styles.txnDetails}>
                          <div className={`${styles.txnIcon} ${isPositive ? styles.iconGreen : styles.iconRed}`}>
                            {isPositive ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}
                          </div>
                          <div>
                            <p className={styles.txnDesc}>{txn.description}</p>
                            <p className={styles.txnType}>{txn.type}</p>
                          </div>
                        </div>
                      </td>
                      <td>{new Date(txn.created_at).toLocaleDateString()}</td>
                      <td>
                        <span className={styles.statusBadge}>{txn.status}</span>
                      </td>
                      <td className={`${styles.amountCell} ${isPositive ? styles.textGreen : ''}`}>
                        {isPositive ? '+' : ''}{formatCurrency(txn.amount)}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
