import type { UserRole } from '../../common/decorators/roles.decorator';

/**
 * Who may do what in the rental (หอพัก) module.
 * The owner / a manager sets up leases, rates and voids bills; front-line staff
 * read meters, run the billing and take payments.
 */
const MANAGERS: UserRole[] = ['platform_admin', 'admin', 'tenant_admin', 'manager', 'owner'];

export const RENTAL_READ_ROLES: UserRole[] = [
  ...MANAGERS,
  'staff',
  'receptionist',
  'front_desk',
  'accountant',
];

/** Leases, residents, utility rates, voiding bills. */
export const RENTAL_MANAGE_ROLES: UserRole[] = [...MANAGERS];

/** Meter readings, billing run, recording payments. */
export const RENTAL_OPS_ROLES: UserRole[] = [...MANAGERS, 'staff', 'receptionist', 'front_desk'];
