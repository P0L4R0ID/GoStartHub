import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyUserSession} from '@/lib/auth-helpers';

// GET - Fetch funding applications
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const opportunityId = searchParams.get('opportunityId');
    const innovatorId = searchParams.get('innovatorId');
    const startupId = searchParams.get('startupId');
    const status = searchParams.get('status');

    // CR-003: Verify authenticated session
    const user = await verifyUserSession();

    if (!user) {
      return NextResponse.json(
          {
            success: false,
            error: 'Authentication required'
          },
          { status: 401 }
      );
    }

// CR-003: Verify permitted roles
    const role = user.role.toUpperCase();

    if (role !== 'USER' && role !== 'ADMIN') {
      return NextResponse.json(
          {
            success: false,
            error: 'Access denied'
          },
          { status: 403 }
      );
    }

    const where: any = {};

    if (opportunityId) {
      where.opportunityId = opportunityId;
    }

// CR-003: Enforce application ownership
    if (role === 'USER') {

      if (innovatorId && innovatorId !== user.id) {
        return NextResponse.json(
            {
              success: false,
              error: 'Unauthorized application access'
            },
            { status: 403 }
        );
      }

      where.innovatorId = user.id;

    } else if (role === 'ADMIN' && innovatorId) {
      where.innovatorId = innovatorId;
    }

    if (startupId) {
      where.startupId = startupId;
    }

    if (status) {
      where.status = status.toUpperCase();
    }

    const applications = await prisma.fundingApplication.findMany({
      where,
      include: {
        opportunity: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return NextResponse.json({ success: true, data: applications });
  } catch (error) {
    console.error('Error fetching funding applications:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch funding applications' },
      { status: 500 }
    );
  }
}

// POST - Create a new funding application
export async function POST(request: NextRequest) {
  try {
    // CR-003: Verify authenticated session
    const user = await verifyUserSession();

    if (!user) {
      return NextResponse.json(
          {
            success: false,
            error: 'Authentication required'
          },
          { status: 401 }
      );
    }

    // CR-003: Only innovators can submit applications
    if (user.role.toUpperCase() !== 'USER') {
      return NextResponse.json(
          {
            success: false,
            error: 'Only innovators can submit applications'
          },
          { status: 403 }
      );
    }

    const body = await request.json();
    const { startupId, opportunityId, message } = body;

// CR-003: Reject conflicting applicant identity
    if (
        body.innovatorId !== undefined &&
        body.innovatorId !== user.id
    ) {
      return NextResponse.json(
          {
            success: false,
            error: 'Applicant identity mismatch'
          },
          { status: 403 }
      );
    }

// CR-003: Use verified account identity
    const innovatorId = user.id;

    // Validation - only require core fields
    if (!opportunityId || !innovatorId || !message) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields: opportunityId, innovatorId, message' },
        { status: 400 }
      );
    }

    // Check for duplicate applications
    const duplicate = await prisma.fundingApplication.findFirst({
      where: {
        opportunityId,
        innovatorId,
        status: 'PENDING',
      },
    });

    if (duplicate) {
      return NextResponse.json(
        { success: false, error: 'You have already submitted an application for this opportunity' },
        { status: 400 }
      );
    }

    // CR-003: Verify startup ownership
    if (startupId !== undefined && startupId !== null) {

      if (
          typeof startupId !== 'string' ||
          !startupId.trim()
      ) {
        return NextResponse.json(
            {
              success: false,
              error: 'Invalid startup ID'
            },
            { status: 400 }
        );
      }

      const startup = await prisma.startup.findFirst({
        where: {
          id: startupId,
          innovatorId: user.id
        }
      });

      if (!startup) {
        return NextResponse.json(
            {
              success: false,
              error: 'Startup ownership verification failed'
            },
            { status: 403 }
        );
      }
    }



    // Create the application
    const newApplication = await prisma.fundingApplication.create({
      data: {
        opportunityId,
        startupId: startupId || null,
        innovatorId,
        innovatorName: user.name || '',
        innovatorEmail: user.email || '',
        message,
        status: 'PENDING',
        // Optional fields
        fullName: body.fullName || null,
        icNumber: body.icNumber || null,
        phoneNumber: body.phoneNumber || null,
        country: body.country || null,
        hasRegisteredCompany: body.hasRegisteredCompany || false,
        companyName: body.companyName || null,
        companyWebsite: body.companyWebsite || null,
        companyDescription: body.companyDescription || null,
        companyIncorporatedDate: body.companyIncorporatedDate || null,
        officeAddress: body.officeAddress || null,
        hasOfficeInMalaysia: body.hasOfficeInMalaysia || null,
        companyStage: body.companyStage || null,
        focusArea: body.focusArea ? JSON.stringify(body.focusArea) : null,
        technologyArea: body.technologyArea ? JSON.stringify(body.technologyArea) : null,
        proposedActivities: body.proposedActivities ? JSON.stringify(body.proposedActivities) : null,
        industryFocus: body.industryFocus ? JSON.stringify(body.industryFocus) : null,
      },
    });

    return NextResponse.json({ success: true, data: newApplication }, { status: 201 });
  } catch (error) {
    console.error('Error creating funding application:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create funding application' },
      { status: 500 }
    );
  }
}

// PATCH - Update application status (for admin approval/rejection)
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { id, status } = body;

    // CR-003: Verify authenticated session
    const user = await verifyUserSession();

    if (!user) {
      return NextResponse.json(
          {
            success: false,
            error: 'Authentication required'
          },
          { status: 401 }
      );
    }

// CR-003: Restrict status updates to administrators
    if (user.role.toUpperCase() !== 'ADMIN') {
      return NextResponse.json(
          {
            success: false,
            error: 'Administrator access required'
          },
          { status: 403 }
      );
    }

    if (
        typeof id !== 'string' ||
        !id.trim() ||
        typeof status !== 'string'
    ) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields: id, status' },
        { status: 400 }
      );
    }

    const normalizedStatus = status.toUpperCase();

    if (
        normalizedStatus !== 'APPROVED' &&
        normalizedStatus !== 'REJECTED' &&
        normalizedStatus !== 'PENDING'
    ) {
      return NextResponse.json(
          { success: false, error: 'Invalid status. Must be PENDING, APPROVED, or REJECTED' },
          { status: 400 }
      );
    }

    const updatedApplication = await prisma.fundingApplication.update({
      where: { id: id },
      data: { status: normalizedStatus },
    });

    return NextResponse.json({ success: true, data: updatedApplication });
  } catch (error) {
    console.error('Error updating funding application:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update funding application' },
      { status: 500 }
    );
  }
}
