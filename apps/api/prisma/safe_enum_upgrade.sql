DO $$
BEGIN
    CREATE TYPE "AdCategory" AS ENUM (
        'GENERAL','TECH','FINANCE','GAMING','NEWS','EDUCATION','ENTERTAINMENT','LIFESTYLE',
        'HEALTH','TRAVEL','SPORTS','AUTOMOTIVE','ECOMMERCE','FOOD','REAL_ESTATE','JOBS',
        'SOCIAL','OTT','MUSIC','UTILITY','PRODUCTIVITY','FITNESS','SHOPPING','SAAS'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE TYPE "InventoryPlatform" AS ENUM ('WEB', 'APP');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'ad_units'
    ) THEN
        ALTER TABLE public.ad_units ADD COLUMN IF NOT EXISTS platform "InventoryPlatform";
        UPDATE public.ad_units SET platform = 'WEB' WHERE platform IS NULL;
        ALTER TABLE public.ad_units ALTER COLUMN platform SET DEFAULT 'WEB';
        ALTER TABLE public.ad_units ALTER COLUMN platform SET NOT NULL;
        ALTER TABLE public.ad_units ALTER COLUMN category DROP DEFAULT;

        IF EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'ad_units'
              AND column_name = 'category'
              AND udt_name = 'text'
        ) THEN
            ALTER TABLE public.ad_units
            ALTER COLUMN category TYPE "AdCategory"
            USING (
                CASE
                    WHEN upper(category) IN (
                        'GENERAL','TECH','FINANCE','GAMING','NEWS','EDUCATION','ENTERTAINMENT','LIFESTYLE',
                        'HEALTH','TRAVEL','SPORTS','AUTOMOTIVE','ECOMMERCE','FOOD','REAL_ESTATE','JOBS',
                        'SOCIAL','OTT','MUSIC','UTILITY','PRODUCTIVITY','FITNESS','SHOPPING','SAAS'
                    ) THEN upper(category)::"AdCategory"
                    ELSE 'GENERAL'::"AdCategory"
                END
            );
        END IF;

        ALTER TABLE public.ad_units ALTER COLUMN category SET DEFAULT 'GENERAL';
        ALTER TABLE public.ad_units ALTER COLUMN category SET NOT NULL;

        CREATE INDEX IF NOT EXISTS ad_units_category_idx ON public.ad_units(category);
        CREATE INDEX IF NOT EXISTS ad_units_platform_idx ON public.ad_units(platform);
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'campaigns'
    ) THEN
        ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS category "AdCategory";
        UPDATE public.campaigns SET category = 'GENERAL' WHERE category IS NULL;
        ALTER TABLE public.campaigns ALTER COLUMN category SET DEFAULT 'GENERAL';
        ALTER TABLE public.campaigns ALTER COLUMN category SET NOT NULL;

        ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS platform "InventoryPlatform";
        UPDATE public.campaigns SET platform = 'WEB' WHERE platform IS NULL;
        ALTER TABLE public.campaigns ALTER COLUMN platform SET DEFAULT 'WEB';
        ALTER TABLE public.campaigns ALTER COLUMN platform SET NOT NULL;

        CREATE INDEX IF NOT EXISTS campaigns_category_idx ON public.campaigns(category);
        CREATE INDEX IF NOT EXISTS campaigns_platform_idx ON public.campaigns(platform);
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'publishers'
    ) THEN
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS integration_code text;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS terms_accepted boolean NOT NULL DEFAULT false;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS terms_version text;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS data_policy_accepted_at timestamptz;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS domain_auto_verified boolean NOT NULL DEFAULT false;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS auto_verification_checked_at timestamptz;
        ALTER TABLE public.publishers ADD COLUMN IF NOT EXISTS auto_verification_note text;
        CREATE UNIQUE INDEX IF NOT EXISTS publishers_integration_code_key ON public.publishers(integration_code);
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'users'
    ) THEN
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS terms_accepted boolean NOT NULL DEFAULT false;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS privacy_accepted boolean NOT NULL DEFAULT false;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS cookie_policy_accepted boolean NOT NULL DEFAULT false;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS policy_version text;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS policies_accepted_at timestamptz;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS cookie_personalization_opt_in boolean NOT NULL DEFAULT false;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS gdpr_consent boolean NOT NULL DEFAULT false;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS ccpa_do_not_sell boolean NOT NULL DEFAULT false;
    END IF;
END $$;
