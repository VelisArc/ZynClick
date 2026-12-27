import { redirect } from 'next/navigation';

export default function Home() {
  // For the V3 architecture, the root path redirects to the login screen
  // until the public marketing pages are ported.
  redirect('/login');
}
