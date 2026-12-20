import { NextResponse } from 'next/server';

export function GET() {
    return NextResponse.json({ error: 'Administrator setup is disabled.' }, { status: 410 });
}
