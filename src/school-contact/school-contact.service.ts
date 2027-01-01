import { Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import type { SchoolContactDto } from './dto/school-contact.dto';

/** What "Kontakta skolan" points at. null where the school has filled nothing in. */
export interface SchoolContactView {
  /** Where absence is reported by telephone. */
  absencePhone: string | null;
  /** The office's number. */
  phone: string | null;
  email: string | null;
}

const NOTHING: SchoolContactView = { absencePhone: null, phone: null, email: null };

/**
 * The school's own telephone numbers and address (20270501090000). Everybody signed in at the school reads them and an
 * administrator with Drift writes them; the database's arms ask the same, and stamp who and when.
 */
@Injectable()
export class SchoolContactService {
  constructor(private readonly prisma: PrismaService) {}

  async read(user: AuthenticatedUser): Promise<SchoolContactView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, (tx) => this.readIn(tx, schoolId));
  }

  async save(dto: SchoolContactDto, user: AuthenticatedUser): Promise<SchoolContactView> {
    const schoolId = requireSchoolId(user);
    const contact = { absencePhone: dto.absencePhone, phone: dto.phone, email: dto.email };
    return this.prisma.withRls(user, async (tx) => {
      await tx.schoolContact.upsert({ where: { schoolId }, create: { schoolId, ...contact }, update: contact });
      return this.readIn(tx, schoolId);
    });
  }

  private async readIn(tx: PrismaClient, schoolId: string): Promise<SchoolContactView> {
    const row = await tx.schoolContact.findUnique({ where: { schoolId }, select: { absencePhone: true, phone: true, email: true } });
    return row ?? NOTHING;
  }
}
