import 'dotenv/config';
import Joi from 'joi';

const envSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().port().default(5000),

  // Database
  MONGODB_URI: Joi.string().uri().required(),
  DB_NAME: Joi.string().required(),

  // JWT
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_EXPIRES_IN: Joi.string().default('7d'),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('30d'),

  // OAuth - Google
  GOOGLE_CLIENT_ID: Joi.string().required(),
  GOOGLE_CLIENT_SECRET: Joi.string().required(),
  GOOGLE_CALLBACK_URL: Joi.string().uri().default('http://localhost:8000/api/auth/google/callback'),
  FRONTEND_URL: Joi.string().uri().default('http://localhost:5173'),

  // OAuth - Microsoft (optional — login only enabled when all three are set)
  MICROSOFT_CLIENT_ID: Joi.string().allow('').default(''),
  MICROSOFT_CLIENT_SECRET: Joi.string().allow('').default(''),
  MICROSOFT_TENANT: Joi.string().allow('').default('common'),
  MICROSOFT_CALLBACK_URL: Joi.string()
    .uri()
    .default('http://localhost:8000/api/v1/auth/microsoft/callback'),

  // OAuth - Apple
  APPLE_CLIENT_ID: Joi.string().required(),
  APPLE_TEAM_ID: Joi.string().required(),
  APPLE_KEY_ID: Joi.string().required(),
  APPLE_PRIVATE_KEY: Joi.string().required(),

  // AWS
  AWS_REGION: Joi.string().default('us-east-1'),
  AWS_ACCESS_KEY_ID: Joi.string().required(),
  AWS_SECRET_ACCESS_KEY: Joi.string().required(),
  AWS_S3_BUCKET_NAME: Joi.string().required(),

  // App
  APP_URL: Joi.string().uri().default('http://localhost:8000'),
  URA_PUBLIC_STORE_BASE_URL: Joi.string().uri().default('https://ura.com.ng'),

  // Email (Mailtrap for development/testing)
  MAILTRAP_TOKEN: Joi.string().optional(),
  MAILTRAP_TEMPLATE_UUID: Joi.string().optional(),

  // SMTP Email Configuration
  SMTP_HOST: Joi.string().default('smtp.gmail.com'),
  SMTP_PORT: Joi.number().default(587),
  SMTP_USER: Joi.string().email().required(),
  SMTP_PASS: Joi.string().required(),
  SMTP_FROM_EMAIL: Joi.string().email().required(),
  SMTP_FROM_NAME: Joi.string().default('Ura'),

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: Joi.number().positive().default(900000), // 15 minutes
  RATE_LIMIT_MAX_REQUESTS: Joi.number().positive().default(1000),
  LOGIN_RATE_LIMIT_MAX: Joi.number().positive().default(10), // login attempts per 15 min per IP + account
  AUTH_RATE_LIMIT_MAX: Joi.number().positive().default(100), // other auth routes per 15 min per IP

  // CORS
  CORS_ORIGIN: Joi.string().default('http://localhost:5173'),

  // File Upload
  MAX_FILE_SIZE: Joi.number().positive().default(5242880), // 5MB
  ALLOWED_FILE_TYPES: Joi.string().default('image/jpeg,image/png,image/gif,application/pdf'),

  // Nuvion provider environments stay separate; values are never returned to clients.
  NUVION_ENV: Joi.string().valid('sandbox', 'live', 'production').default('sandbox'),
  NUVION_SANDBOX_BASE_URL: Joi.string().uri().default('https://api.nuvion.dev'),
  NUVION_SANDBOX_SECRET_KEY: Joi.string().allow('').default(''),
  NUVION_SANDBOX_WEBHOOK_SECRET: Joi.string().allow('').default(''),
  NUVION_LIVE_BASE_URL: Joi.string().uri().default('https://api.nuvion.co'),
  NUVION_LIVE_SECRET_KEY: Joi.string().allow('').default(''),
  NUVION_LIVE_WEBHOOK_SECRET: Joi.string().allow('').default(''),
  NUVION_TIMEOUT_MS: Joi.number().integer().min(1000).max(60000).default(20000),
  URA_TREASURY_ACCOUNT_ID: Joi.string().allow('').default(''),
  URA_TREASURY_LEGAL_NAME: Joi.string().allow('').default(''),
  URA_TREASURY_ADDRESS_LINE1: Joi.string().allow('').default(''),
  URA_TREASURY_CITY: Joi.string().allow('').default(''),
  URA_TREASURY_STATE: Joi.string().allow('').default(''),
  URA_TREASURY_POSTAL_CODE: Joi.string().allow('').default(''),
  URA_IDENTITY_HMAC_KEY: Joi.string().allow('').default(''),
  URA_PLATFORM_FEE_BPS: Joi.number().integer().min(0).max(10000).default(150),
  URA_COMMISSION_TERMS_VERSION: Joi.string()
    .trim()
    .min(1)
    .max(80)
    .default('merchant-commission-v1'),
  NUVION_AUTOMATED_COMMERCIAL_DEBITS_APPROVED: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  ENABLE_WALLET_ONBOARDING: Joi.boolean().truthy('true').falsy('false').default(false),
  ENABLE_NUVION_COMPANY_ONBOARDING: Joi.boolean().truthy('true').falsy('false').default(false),
  ENABLE_PERSONAL_MERCHANT_SALES: Joi.boolean().truthy('true').falsy('false').default(false),
  ENABLE_NUVION_COLLECTIONS: Joi.boolean().truthy('true').falsy('false').default(false),
  ENABLE_AUTOMATIC_COMMISSION: Joi.boolean().truthy('true').falsy('false').default(false),
  ENABLE_WITHDRAWALS: Joi.boolean().truthy('true').falsy('false').default(false),
  NUVION_NGN_BANK_TRANSFER_FEE_MINOR: Joi.number().integer().min(0).allow('').optional(),
  ENABLE_INTERNATIONAL_TRANSFERS: Joi.boolean().truthy('true').falsy('false').default(false),
  NUVION_FX_ALLOWED_ROUTES: Joi.string().allow('').default(''),
  NUVION_FX_TRANSFER_FEES_MINOR: Joi.string().allow('').default(''),
  ENABLE_FLUTTERWAVE_COLLECTIONS: Joi.boolean().truthy('true').falsy('false').default(false),
}).unknown();

const { error, value: envVars } = envSchema.validate(process.env);

if (error) {
  throw new Error(`Config validation error: ${error.message}`);
}

export const config = {
  env: envVars.NODE_ENV,
  port: envVars.PORT,

  database: {
    uri: envVars.MONGODB_URI,
    name: envVars.DB_NAME,
  },

  jwt: {
    secret: envVars.JWT_SECRET,
    expiresIn: envVars.JWT_EXPIRES_IN,
    refreshSecret: envVars.JWT_REFRESH_SECRET,
    refreshExpiresIn: envVars.JWT_REFRESH_EXPIRES_IN,
  },

  oauth: {
    google: {
      clientId: envVars.GOOGLE_CLIENT_ID,
      clientSecret: envVars.GOOGLE_CLIENT_SECRET,
      callbackUrl: envVars.GOOGLE_CALLBACK_URL,
    },
    apple: {
      clientId: envVars.APPLE_CLIENT_ID,
      teamId: envVars.APPLE_TEAM_ID,
      keyId: envVars.APPLE_KEY_ID,
      privateKey: envVars.APPLE_PRIVATE_KEY,
    },
    microsoft: {
      clientId: envVars.MICROSOFT_CLIENT_ID,
      clientSecret: envVars.MICROSOFT_CLIENT_SECRET,
      tenant: envVars.MICROSOFT_TENANT,
      callbackUrl: envVars.MICROSOFT_CALLBACK_URL,
    },
  },

  frontend: {
    url: envVars.FRONTEND_URL,
  },

  aws: {
    region: envVars.AWS_REGION,
    accessKeyId: envVars.AWS_ACCESS_KEY_ID,
    secretAccessKey: envVars.AWS_SECRET_ACCESS_KEY,
    s3BucketName: envVars.AWS_S3_BUCKET_NAME,
  },

  app: {
    url: envVars.APP_URL,
    publicStoreBaseUrl: envVars.URA_PUBLIC_STORE_BASE_URL,
  },

  financial: {
    nuvionEnvironment: envVars.NUVION_ENV,
    nuvionSandboxBaseUrl: envVars.NUVION_SANDBOX_BASE_URL,
    nuvionLiveBaseUrl: envVars.NUVION_LIVE_BASE_URL,
    treasuryAccountId: envVars.URA_TREASURY_ACCOUNT_ID,
    treasuryLegalName: envVars.URA_TREASURY_LEGAL_NAME,
    treasuryAddress: {
      line1: envVars.URA_TREASURY_ADDRESS_LINE1,
      city: envVars.URA_TREASURY_CITY,
      state: envVars.URA_TREASURY_STATE,
      postalCode: envVars.URA_TREASURY_POSTAL_CODE,
      country: 'NG',
    },
    platformFeeBps: envVars.URA_PLATFORM_FEE_BPS,
    nuvionNgnBankTransferFeeMinor: envVars.NUVION_NGN_BANK_TRANSFER_FEE_MINOR,
    commissionTermsVersion: envVars.URA_COMMISSION_TERMS_VERSION,
    nuvionAutomatedCommercialDebitsApproved: envVars.NUVION_AUTOMATED_COMMERCIAL_DEBITS_APPROVED,
    flags: {
      walletOnboarding: envVars.ENABLE_WALLET_ONBOARDING,
      companyOnboarding: envVars.ENABLE_NUVION_COMPANY_ONBOARDING,
      personalMerchantSales: envVars.ENABLE_PERSONAL_MERCHANT_SALES,
      nuvionCollections: envVars.ENABLE_NUVION_COLLECTIONS,
      automaticCommission: envVars.ENABLE_AUTOMATIC_COMMISSION,
      withdrawals: envVars.ENABLE_WITHDRAWALS,
      internationalTransfers: envVars.ENABLE_INTERNATIONAL_TRANSFERS,
      flutterwaveCollections: envVars.ENABLE_FLUTTERWAVE_COLLECTIONS,
    },
  },

  email: {
    token: envVars.MAILTRAP_TOKEN,
    uuid: envVars.MAILTRAP_TEMPLATE_UUID,
    smtp: {
      host: envVars.SMTP_HOST,
      port: envVars.SMTP_PORT,
      user: envVars.SMTP_USER,
      pass: envVars.SMTP_PASS,
      from: {
        email: envVars.SMTP_FROM_EMAIL,
        name: envVars.SMTP_FROM_NAME,
      },
      env: envVars.NODE_ENV,
    },
  },

  rateLimit: {
    windowMs: envVars.RATE_LIMIT_WINDOW_MS,
    maxRequests: envVars.RATE_LIMIT_MAX_REQUESTS,
    loginMax: envVars.LOGIN_RATE_LIMIT_MAX,
    authMax: envVars.AUTH_RATE_LIMIT_MAX,
  },

  cors: {
    origin: envVars.CORS_ORIGIN,
  },

  upload: {
    maxFileSize: envVars.MAX_FILE_SIZE,
    allowedTypes: envVars.ALLOWED_FILE_TYPES.split(','),
  },
};
