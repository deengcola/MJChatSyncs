import { NextResponse } from 'next/server';
import { aiDataRepo } from '@/repositories';
import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

const EVENTS = new Set(['login', 'signup']);
const STATUSES = new Set(['success', 'failed']);
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);

export async function POST(request: Request) {
  try {
    const headerList = await headers();
    const ipAddress = (headerList.get('x-forwarded-for') || '127.0.0.1').split(',')[0].trim();
    const userAgent = clip(headerList.get('user-agent'), 512) || 'unknown';

    const rl = checkRateLimit(`auth-event:${ipAddress}`, { limit: 20, windowMs: 60_000 });
    if (!rl.success) return rateLimitResponse(rl);

    const body = await request.json();
    const event = clip(body?.event, 16);
    const status = clip(body?.status, 16);
    const email = clip(body?.email, 254);
    if (!event || !email || !EVENTS.has(event) || !status || !STATUSES.has(status)) {
      return NextResponse.json({ error: 'Missing or invalid parameters' }, { status: 400 });
    }

    // Identity for successful events comes from the session, never the body.
    let userId: string | null = null;
    let sessionEmail: string | null = null;
    if (status === 'success') {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || (body?.userId && body.userId !== user.id)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      userId = user.id;
      sessionEmail = user.email ?? email;
    }

    await aiDataRepo.logAuthEvent({
      userId,
      email: sessionEmail ?? email,
      eventType: event,
      status,
      ipAddress,
      userAgent,
      errorMessage: clip(body?.error, 500),
    });

    if (userId) {
      await aiDataRepo.upsertUser(userId, {
        email: sessionEmail ?? email,
        fullName: clip(body?.fullName, 200),
      });
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    console.error('[API/auth/event] Error logging auth event:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
