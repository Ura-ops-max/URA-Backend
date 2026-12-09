import Joi from 'joi';
import {
  createSchema,
  optionalNameSchema,
  usernameSchema,
  bioSchema,
  uriSchema,
} from './common.schemas';

const userProfileFields = {
  firstName: optionalNameSchema.label('First name').messages({
    'string.min': 'First name must be at least 2 characters long',
    'string.max': 'First name cannot exceed 50 characters',
  }),

  lastName: optionalNameSchema.label('Last name').messages({
    'string.min': 'Last name must be at least 2 characters long',
    'string.max': 'Last name cannot exceed 50 characters',
  }),

  // username: usernameSchema,
  username: usernameSchema.optional().messages({
    'string.min': 'Username must be at least 3 characters long',
    'string.max': 'Username cannot exceed 30 characters',
  }),

  bio: bioSchema,

  businessName: Joi.string().min(2).max(100).trim().allow('', null).optional().messages({
    'string.min': 'Business name must be at least 2 characters long',
    'string.max': 'Business name cannot exceed 100 characters',
  }),

  profilePicture: uriSchema.label('Profile picture'),

  coverPicture: uriSchema.label('Cover picture'),

  // Contact details editable from the personal profile.
  phone: Joi.string().allow('', null).optional(),
};

export const userBusinessFields = {
  businessName: Joi.string().min(2).max(100).trim().allow('', null).optional().messages({
    'string.min': 'Business name must be at least 2 characters long',
    'string.max': 'Business name cannot exceed 100 characters',
  }),
  category: Joi.string().optional(),
  about: bioSchema,
  phone: Joi.string().allow('', null).optional(),
  website: Joi.string().uri().allow('', null).optional(),
  fullAddress: Joi.string().allow('', null).optional(),
  // Location fields — `state` is what delivery (Fez) pricing depends on.
  street: Joi.string().allow('', null).optional(),
  city: Joi.string().allow('', null).optional(),
  state: Joi.string().allow('', null).optional(),
  country: Joi.string().allow('', null).optional(),
  email: Joi.string().email().allow('', null).optional(),
  // The shop's exact spot ("Use my current location"), for courier pickups.
  // Both or neither.
  latitude: Joi.number().min(-90).max(90).optional(),
  longitude: Joi.number().min(-180).max(180).optional(),
  // Google visibility (all optional).
  area: Joi.string().max(80).trim().allow('', null).optional(),
  hasPhysicalStore: Joi.boolean().optional(),
  showStreetAddress: Joi.boolean().optional(),
  showOnGoogle: Joi.boolean().optional(),
  businessLogo: uriSchema.label('Business Logo'),
  businessCover: uriSchema.label('Business Cover'),
  operatingHours: Joi.array()
    .items(
      Joi.object({
        day: Joi.string().required(),
        open: Joi.string().required(),
        close: Joi.string().required(),
      })
    )
    .optional(),
};

export const userSchemas = {
  updateProfile: createSchema(userProfileFields).min(1).messages({
    'object.min': 'At least one field is required for update',
  }),
  updateBusiness: createSchema(userBusinessFields).and('latitude', 'longitude').min(1).messages({
    'object.min': 'At least one field is required for update',
  }),
};

export const updateProfileSchema = { body: userSchemas.updateProfile };
export const updateBusinessSchema = { body: userSchemas.updateBusiness };
