import { count } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { clients } from '../db/schema.ts';

const DEFAULT_CLIENTS = [
  { name: 'ZIPPEE SDD', code: 'ZIPPEE-SDD', category: 'Same-Day Delivery', headquarters: 'Bengaluru' },
  { name: 'OZI', code: 'OZI', category: 'Last-Mile Fleet', headquarters: 'Mumbai' },
  { name: 'FAIRDEAL', code: 'FAIRDEAL', category: 'E-Commerce Delivery', headquarters: 'New Delhi' },
  { name: 'ZOMATO', code: 'ZOMATO', category: 'Food Delivery', headquarters: 'Gurugram' },
  { name: 'SWIGGY INSTAMART', code: 'SWIGGY-IM', category: 'Quick Commerce', headquarters: 'Bengaluru' },
  { name: 'BLITZ', code: 'BLITZ', category: 'Hyperlocal Logistics', headquarters: 'Hyderabad' },
  { name: 'Licious', code: 'LICIOUS', category: 'Fresh Delivery', headquarters: 'Bengaluru' },
];

let seededCheckDone = false;

export async function ensureDefaultClients(): Promise<void> {
  if (seededCheckDone) return;
  try {
    const [{ total }] = await db.select({ total: count() }).from(clients);
    if (Number(total) === 0) {
      await db.insert(clients).values(DEFAULT_CLIENTS).onConflictDoNothing();
    }
    seededCheckDone = true;
  } catch (err) {
    console.error('Failed to ensure default clients:', err);
  }
}
