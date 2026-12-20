import { createUserSession, deleteUserSession, verifyAdminSession } from '@/lib/auth-helpers';

export async function checkAdminAuth() {
    return Boolean(await verifyAdminSession());
}

import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';

export async function loginAdmin(formData: FormData) {
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;

    if (!email || !password) {
        return { success: false, error: 'Email and password are required' };
    }

    try {
        const user = await prisma.user.findUnique({
            where: { email },
        });

        if (!user) {
            return { success: false, error: 'Invalid email or password' };
        }

        if (user.role.toUpperCase() !== 'ADMIN') {
            return { success: false, error: 'Unauthorized: Admin access only' };
        }

        const isValid = await bcrypt.compare(password, user.password);

        if (!isValid) {
            return { success: false, error: 'Invalid email or password' };
        }

        await createUserSession(user.id);

        // Return user data to be stored in localStorage on client
        return {
            success: true,
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
                role: user.role,
            }
        };
    } catch (error) {
        console.error('Login error:', error);
        return { success: false, error: 'An error occurred during login' };
    }
}

export async function logoutAdmin() {
    await deleteUserSession();
}
