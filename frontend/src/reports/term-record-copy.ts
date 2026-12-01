import {
  CalendarCheck,
  HeartHandshake,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import type { TermRecordKind } from './term-records'

/**
 * Page copy shared by the class-level term-record pages (Teacher's Remarks)
 * and the pupil-level Attendance, Interest, Conduct and Attitude pages.
 *
 * Keeping it in one module means the four pupil-development screens and the
 * remarks screen can never drift into different names or descriptions.
 */
export const PAGE_COPY: Record<
  TermRecordKind,
  {
    title: string
    description: string
    noun: string
    saveLabel: string
    icon: typeof CalendarCheck
    emptyTitle: string
    emptyDescription: string
  }
> = {
  attendance: {
    title: 'Class attendance',
    description:
      "Record the school days in the term and each pupil's days present. Only your assigned class teacher can edit these values, and they are copied into the report snapshot at generation time.",
    noun: 'Attendance',
    saveLabel: 'Save attendance',
    icon: CalendarCheck,
    emptyTitle: 'No pupils in this class',
    emptyDescription:
      'Add pupils to this class before recording attendance for the term.',
  },
  remarks: {
    title: "Teacher's remarks",
    description:
      "Write an individual end-of-term remark for each pupil. Every remark is stored per pupil, class, academic year and term, and is copied into the report snapshot at generation time.",
    noun: 'Remarks',
    saveLabel: 'Save remarks',
    icon: MessageSquareText,
    emptyTitle: 'No pupils in this class',
    emptyDescription:
      'Add pupils to this class before writing teacher remarks for the term.',
  },
  attitude: {
    title: 'Attitude',
    description:
      "Record each pupil's attitude for the term using the same free-text form printed on the report card. No grading scale is applied, and the saved note is copied into the report snapshot at generation time.",
    noun: 'Attitude',
    saveLabel: 'Save attitude notes',
    icon: HeartHandshake,
    emptyTitle: 'No pupils in this class',
    emptyDescription:
      'Add pupils to this class before recording attitude notes for the term.',
  },
  interest: {
    title: 'Interest',
    description:
      "Record each pupil's interests for the term using the same free-text form printed on the report card. No grading scale is applied, and the saved note is copied into the report snapshot at generation time.",
    noun: 'Interest',
    saveLabel: 'Save interest notes',
    icon: Sparkles,
    emptyTitle: 'No pupils in this class',
    emptyDescription:
      'Add pupils to this class before recording interest notes for the term.',
  },
  conduct: {
    title: 'Conduct',
    description:
      "Record each pupil's conduct for the term using the same free-text form printed on the report card. No grading scale is applied, and the saved note is copied into the report snapshot at generation time.",
    noun: 'Conduct',
    saveLabel: 'Save conduct notes',
    icon: ShieldCheck,
    emptyTitle: 'No pupils in this class',
    emptyDescription:
      'Add pupils to this class before recording conduct notes for the term.',
  },
}
