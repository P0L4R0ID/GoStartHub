import { NextResponse } from 'next/server';
import { verifyUserSession } from '@/lib/auth-helpers';

export async function GET() {
    try {
        const user = await verifyUserSession();
        if (!user) {
            return NextResponse.json(
                { role: null, error: 'Not authenticated' },
                { status: 401 }
            );
        }

        return NextResponse.json({
            role: user.role.toUpperCase(),
            userId: user.id,
            name: user.name,
            email: user.email
        }, { status: 200 });

    } catch (error) {
        console.error('Get user role error:', error);
        return NextResponse.json(
            { role: null, error: 'Internal server error' },
            { status: 500 }
        );
    }
}
