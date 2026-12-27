export type Role = 'PUBLISHER' | 'ADMIN' | 'ADVERTISER';

export interface User {
  id: string;
  email: string;
  role: Role;
  name?: string;
  createdAt: Date;
}

export interface Campaign {
  id: string;
  title: string;
  status: 'DRAFT' | 'PENDING' | 'ACTIVE' | 'PAUSED' | 'REJECTED';
  budget: number;
  spent: number;
}
