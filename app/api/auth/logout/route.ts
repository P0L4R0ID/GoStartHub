import { NextResponse } from 'next/server';
import { deleteUserSession } from '@/lib/auth-helpers';

export async function POST() {
    await deleteUserSession();
    return new NextResponse(null, { status: 204 });
}
