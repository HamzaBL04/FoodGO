'use strict';

const { z } = require('zod');
const { ZONE_CODES } = require('../domain/serviceArea');

const phone = z.string().trim().regex(/^\+216\d{8}$/, 'phone number must look like +216XXXXXXXX');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'must be HH:MM');
const password = z.string().min(8, 'password must be at least 8 characters').max(128);
const identity = z.string().trim().min(3).max(120);
// FR-32 / BR-17: the Lac 3 / Zone Industrielle Le Kram area only (ADR-0007).
const serviceZone = z.enum(ZONE_CODES, { message: 'FoodGO serves only Lac 3 / Zone Industrielle Le Kram (LAC3_ZI_KRAM)' });

const schemas = {
  signIn: z.object({
    identity,
    password: z.string().min(1).max(128),
  }),
  otpRequest: z.object({ phoneNumber: phone }),
  otpVerify: z.object({ challengeId: z.string().min(5), code: z.string().regex(/^\d{6}$/, 'code must be 6 digits') }),

  createRestaurant: z.object({
    name: z.string().trim().min(2).max(80),
    orderingDeadline: hhmm,
    address: z.string().trim().max(200).optional(),
    serviceZone,
  }),
  provisionStaff: z.object({
    restaurantId: z.string().min(3),
    identity,
    fullName: z.string().trim().min(2).max(80),
    password,
  }),

  menuItem: z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(240).default(''),
    price: z.number().positive().max(1000),
    available: z.boolean().default(true),
  }),
  menuItemPatch: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      description: z.string().trim().max(240).optional(),
      price: z.number().positive().max(1000).optional(),
      available: z.boolean().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
  settings: z.object({
    orderingDeadline: hhmm,
    cashOnDeliveryEnabled: z.boolean(),
    ePaymentEnabled: z.boolean(),
  }),
  registerCustomer: z.object({
    fullName: z.string().trim().min(2).max(80),
    phoneNumber: phone,
    organizationId: z.string().min(3),
    eligible: z.boolean().default(true),
    identityVerified: z.literal(true, { message: 'identity must be verified in person before registration (BR-05)' }),
  }),
  customerPatch: z
    .object({ eligible: z.boolean().optional(), status: z.enum(['ACTIVE', 'SUSPENDED']).optional() })
    .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
  organization: z.object({
    name: z.string().trim().min(2).max(80),
    type: z.enum(['WORKPLACE', 'CAMPUS', 'INSTITUTION']),
    serviceZone,
  }),
  deliveryPerson: z.object({
    identity,
    fullName: z.string().trim().min(2).max(80),
    phoneNumber: phone.optional(),
    password,
  }),
  assign: z.object({ deliveryPersonId: z.string().min(3) }),

  // ADR-0009: optional device coordinates at checkout, checked against the
  // service-area bounding box in Order Management.
  submitOrder: z.object({
    restaurantId: z.string().min(3),
    items: z
      .array(z.object({ menuItemId: z.string().min(3), quantity: z.number().int().min(1).max(50) }))
      .min(1, 'an order needs at least one item')
      .max(30),
    paymentMethod: z.enum(['CASH_ON_DELIVERY', 'E_PAYMENT']),
    destinationLocation: z
      .object({ latitude: z.number().finite(), longitude: z.number().finite() })
      .optional(),
  }),
  locationPing: z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracyMeters: z.number().nonnegative().max(5000).optional(),
  }),
  confirmDelivery: z.object({ cashCollected: z.boolean().optional() }),

  // ADR-0008: the code is checked against its list in the component (closeReasons.js).
  closeWithReason: z.object({
    reasonCode: z.string().min(2).max(40),
    note: z.string().trim().max(200).optional(),
  }),

  // ADR-0011: Noon Run create / reassign.
  createDeliveryRun: z.object({
    deliveryPersonId: z.string().min(3),
    orderIds: z.array(z.string().min(3)).min(1).max(200)
      .refine((ids) => new Set(ids).size === ids.length, 'orderIds must not contain duplicates'),
  }),
  changeRunCourier: z.object({
    deliveryPersonId: z.string().min(3),
  }),
};

module.exports = { schemas };
