'use client';

import { createContext, useContext } from 'react';

export type DashboardUser = { name?: string; email: string; role: string };
export const DashboardUserContext = createContext<DashboardUser | null>(null);
export const useDashboardUser = () => useContext(DashboardUserContext);
