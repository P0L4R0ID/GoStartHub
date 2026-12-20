import { prisma } from './prisma';
import { verifyUserSession } from './auth-helpers';

/**
 * Get the user ID from a verified session
 */
export async function getUserIdFromCookies(): Promise<string | null> {
    return (await verifyUserSession())?.id ?? null;
}

/**
 * Get user with role from database
 */
export async function getUserWithRole(userId: string) {
    return await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
        }
    });
}

/**
 * Check if user is authenticated (has valid session)
 */
export async function requireAuth(): Promise<string> {
    const userId = await getUserIdFromCookies();
    if (!userId) {
        throw new Error('Authentication required');
    }
    return userId;
}

/**
 * Check if user has ADMIN role
 */
export async function requireAdmin(): Promise<string> {
    const userId = await requireAuth();
    const user = await getUserWithRole(userId);

    if (user?.role.toUpperCase() !== 'ADMIN') {
        throw new Error('Admin access required');
    }

    return userId;
}

/**
 * Check if user has MENTOR role
 */
export async function requireMentor(): Promise<string> {
    const userId = await requireAuth();
    const user = await getUserWithRole(userId);

    if (user?.role.toUpperCase() !== 'MENTOR') {
        throw new Error('Mentor access required');
    }

    return userId;
}

/**
 * Get user role
 */
export async function getUserRole(userId: string): Promise<string | null> {
    const user = await getUserWithRole(userId);
    return user?.role || null;
}
