import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { SignJWT, jwtVerify } from 'jose';

export async function verifyMentorSession() {

    const user = await verifyUserSession();

    if (!user) {
        return null;
    }

    if (user.role.toUpperCase() !== 'MENTOR') {
        return null;
    }

    return user;
}

// CR-003: Retrieve server-side session secret
function getSessionSecret() {
    const secret = process.env.SESSION_SECRET;

    if (!secret || secret.length < 32) {
        throw new Error('Invalid SESSION_SECRET configuration');
    }

    return new TextEncoder().encode(secret);
}

// CR-003: Create authenticated session
export async function createUserSession(userId: string) {
    const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(userId)
        .setIssuer('gostarthub')
        .setAudience('gostarthub-web')
        .setIssuedAt()
        .setExpirationTime('2h')
        .sign(getSessionSecret());

    const cookieStore = await cookies();

    cookieStore.set('gostarthub_session', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 2
    });
}

// CR-003: Verify authenticated user session
// CR-003: Secure authenticated session verification
export async function verifyUserSession() {
    const cookieStore = await cookies();

    const session = cookieStore.get(
        'gostarthub_session'
    );

    // Reject unauthenticated requests
    if (!session?.value) {
        return null;
    }

    const secret = getSessionSecret();

    let userId: string;

    try {
        // Verify token signature and expiration
        const { payload } = await jwtVerify(
            session.value,
            secret,
            {
                algorithms: ['HS256'],
                issuer: 'gostarthub',
                audience: 'gostarthub-web',
                requiredClaims: ['sub', 'exp', 'iat']
            }
        );

        if (
            typeof payload.sub !== 'string' ||
            !payload.sub.trim()
        ) {
            return null;
        }

        userId = payload.sub;

    } catch {
        // Reject invalid, expired or manipulated sessions
        return null;
    }

    // Retrieve verified identity and current database role
    const user = await prisma.user.findUnique({
        where: {
            id: userId
        },
        select: {
            id: true,
            name: true,
            email: true,
            role: true
        }
    });

    return user;
}

// CR-003: Remove all authentication cookies
export async function deleteUserSession() {
    const cookieStore = await cookies();

    cookieStore.delete('gostarthub_session');
    cookieStore.delete('gostarthub_user_id');
    cookieStore.delete('gostarthub_admin_session');
    cookieStore.delete('gostarthub_mentor_session');
}


// CR-003: Verify authenticated administrator
export async function verifyAdminSession() {

    // Verify signed session
    const user = await verifyUserSession();

    // Reject unauthenticated users
    if (!user) {
        return null;
    }

    // Verify administrator role from database
    if (user.role.toUpperCase() !== 'ADMIN') {
        return null;
    }

    return user;
}
export async function getUserFromSession() {
    return await verifyUserSession();
}
