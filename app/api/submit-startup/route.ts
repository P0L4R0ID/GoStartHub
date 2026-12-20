import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyUserSession } from '@/lib/auth-helpers';

// CR-002: Server-side file validation
async function validateFile(
    file: FormDataEntryValue | null,
    fieldName: string,
    fileType: 'pdf' | 'image',
    required = false
): Promise<string | null> {

    if (file === null) {
        return required ? `${fieldName} is required.` : null;
    }

    if (typeof file === 'string' || file.size === 0) {
        return `${fieldName} must be a non-empty file.`;
    }

    const maxSize = fileType === 'pdf'
        ? 2_000_000
        : 1_000_000;

    if (file.size > maxSize) {
        return `${fieldName} exceeds the maximum size of ${
            fileType === 'pdf' ? '2 MB' : '1 MB'
        }.`;
    }

    const dotIndex = file.name.lastIndexOf('.');

    const extension = dotIndex > 0
    ? file.name.slice(dotIndex + 1).toLowerCase()
    : '';
    const mimeType = file.type.toLowerCase();

    const header = Buffer.from(
        await file.slice(0, 8).arrayBuffer()
    );

    const isPDF =
        header.subarray(0, 5).equals(Buffer.from('%PDF-'));

    const isPNG =
        header.equals(
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
        );

    const isJPEG =
        header[0] === 0xFF &&
        header[1] === 0xD8 &&
        header[2] === 0xFF;

    if (fileType === 'pdf') {
        if (extension !== 'pdf' ||
            mimeType !== 'application/pdf' ||
            !isPDF) {
            return `${fieldName} must be a valid PDF file.`;
        }
    } else {
        const validPNG =
            extension === 'png' &&
            mimeType === 'image/png' &&
            isPNG;

        const validJPEG =
            (extension === 'jpg' || extension === 'jpeg') &&
            mimeType === 'image/jpeg' &&
            isJPEG;

        if (!validPNG && !validJPEG) {
            return `${fieldName} must be a valid PNG or JPEG file.`;
        }
    }

    return null;
}
export async function POST(request: Request) {
    try {
        const user = await verifyUserSession();
        if (!user) {
            return NextResponse.json({ error: 'Please sign in before submitting your startup.' }, { status: 401 });
        }

        const formData = await request.formData();

        // Extract fields
        const title = formData.get('title') as string;
        const description = formData.get('description') as string;
        const category = formData.get('category') as string;
        const stage = formData.get('stage') as string;
        const projectType = formData.get('projectType') as string;
        const companyName = formData.get('companyName') as string | null;
        const linkedIn = formData.get('linkedIn') as string;
        const email = formData.get('email') as string;
        const website = formData.get('website') as string | null;
        const teamMembers = formData.get('teamMembers') as string;
        const pitchDeck = formData.get('pitchDeck') as File;
        const milestones = formData.get('milestones') as string | null;

        // New fields
        const logo = formData.get('logo') as File | null;
        const bannerImage = formData.get('bannerImage') as File | null;
        const problem = formData.get('problem') as string | null;
        const solution = formData.get('solution') as string | null;
        const targetCustomers = formData.get('targetCustomers') as string | null;
        const demoVideoUrl = formData.get('demoVideoUrl') as string | null;
        const university = formData.get('university') as string | null;

        // CR-002: Validate all files before storage upload
        for (const field of ['pitchDeck', 'logo', 'bannerImage']) {
            if (formData.getAll(field).length > 1) {
                return NextResponse.json(
                    { error: `Multiple files supplied for ${field}.` },
                    { status: 400 }
                );
            }
        }

        const validationErrors = await Promise.all([
            validateFile(pitchDeck, 'Pitch deck', 'pdf', true),
            validateFile(logo, 'Logo', 'image'),
            validateFile(bannerImage, 'Banner image', 'image')
        ]);

        const validationError = validationErrors.find(
            error => error !== null
        );

        if (validationError) {
            return NextResponse.json(
                { error: validationError },
                { status: 400 }
            );
        }

        // Validate teamMembers JSON
        try {
            JSON.parse(teamMembers);
        } catch (e) {
            return NextResponse.json({ error: 'Invalid team members data' }, { status: 400 });
        }

        // Initialize storage inside the handler so configuration errors return JSON.
        if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
            return NextResponse.json({ error: 'File storage is not configured. Please contact the site administrator.' }, { status: 503 });
        }
        const { supabase } = await import('@/lib/supabase');

        // Upload Pitch Deck
        const bytes = await pitchDeck.arrayBuffer();
        const buffer = Buffer.from(bytes);
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const filename = pitchDeck.name.replace(/\.[^/.]+$/, "") + '-' + uniqueSuffix + '.pdf';
        const filePath = `pitch-decks/${filename}`;

        const { error: uploadError } = await supabase.storage
            .from('uploads')
            .upload(filePath, buffer, { contentType: 'application/pdf', upsert: false });

        if (uploadError) {
            console.error('Supabase upload error (pitch deck):', uploadError);
            return NextResponse.json({ error: 'Failed to upload pitch deck' }, { status: 500 });
        }

        const { data: urlData } = supabase.storage.from('uploads').getPublicUrl(filePath);
        const publicUrl = urlData.publicUrl;

        // Upload Logo (if provided)
        let logoUrl = null;
        if (logo) {
            const logoBytes = await logo.arrayBuffer();
            const logoBuffer = Buffer.from(logoBytes);
            const logoFilename = 'logo-' + uniqueSuffix + (logo.type.toLowerCase() === 'image/png' ? '.png' : '.jpg');
            const logoPath = `logos/${logoFilename}`;

            const { error: logoUploadError } = await supabase.storage
                .from('uploads')
                .upload(logoPath, logoBuffer, { contentType: logo.type, upsert: false });

            if (!logoUploadError) {
                const { data: logoUrlData } = supabase.storage.from('uploads').getPublicUrl(logoPath);
                logoUrl = logoUrlData.publicUrl;
            } else {
                console.error('Supabase upload error (logo):', logoUploadError);
            }
        }

        // Upload Banner Image (if provided)
        let bannerImageUrl = null;
        if (bannerImage) {
            const bannerBytes = await bannerImage.arrayBuffer();
            const bannerBuffer = Buffer.from(bannerBytes);
            const bannerExt =
                bannerImage.type.toLowerCase() === 'image/png'
                    ? 'png'
                    : 'jpg';
            const bannerFilename = 'banner-' + uniqueSuffix + '.' + bannerExt;
            const bannerPath = `banners/${bannerFilename}`;

            const { error: bannerUploadError } = await supabase.storage
                .from('uploads')
                .upload(bannerPath, bannerBuffer, { contentType: bannerImage.type, upsert: false });

            if (!bannerUploadError) {
                const { data: bannerUrlData } = supabase.storage.from('uploads').getPublicUrl(bannerPath);
                bannerImageUrl = bannerUrlData.publicUrl;
            } else {
                console.error('Supabase upload error (banner):', bannerUploadError);
            }
        }

        // Save to database
        await prisma.startup.create({
            data: {
                title,
                description,
                category,
                stage,
                projectType,
                companyName,
                contactLinkedIn: linkedIn,
                contactEmail: email,
                contactWebsite: website,
                teamMembers, // Stored as JSON string
                milestones,
                pitchDeck: publicUrl,

                // New fields
                logo: logoUrl,
                bannerImage: bannerImageUrl,
                problem,
                solution,
                targetCustomers,
                demoVideoUrl,
                university,

                status: 'PENDING',
                innovatorId: user.id
            }
        });

        return NextResponse.json(
            { message: 'Your startup has been submitted successfully and is pending approval.' },
            { status: 200 }
        );
    } catch (error) {
        console.error('Submission error:', error);
        return NextResponse.json(
            { error: 'Failed to submit startup. Please try again later.' },
            { status: 500 }
        );
    }
}
