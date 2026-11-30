CREATE TABLE "fintrack"."monthly_ai_budget" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"cycle_key" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monthly_ai_budget_cycle_check" CHECK (cycle_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "monthly_ai_budget_amount_check" CHECK ("fintrack"."monthly_ai_budget"."amount_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_account_setting" ADD COLUMN "ai_budget_monthly_minor" bigint;--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_account_setting" ADD COLUMN "ai_budget_first_cycle" text;--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_ai_budget" ADD CONSTRAINT "monthly_ai_budget_owner_id_app_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "fintrack"."app_owner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_ai_budget" ADD CONSTRAINT "monthly_ai_budget_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "fintrack"."account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "monthly_ai_budget_account_cycle_uq" ON "fintrack"."monthly_ai_budget" USING btree ("account_id","cycle_key");--> statement-breakpoint
CREATE INDEX "monthly_ai_budget_owner_idx" ON "fintrack"."monthly_ai_budget" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_account_setting" ADD CONSTRAINT "monthly_account_setting_ai_budget_check" CHECK (("fintrack"."monthly_account_setting"."ai_budget_monthly_minor" is null and "fintrack"."monthly_account_setting"."ai_budget_first_cycle" is null) or ("fintrack"."monthly_account_setting"."ai_budget_monthly_minor" is not null and "fintrack"."monthly_account_setting"."ai_budget_first_cycle" is not null and "fintrack"."monthly_account_setting"."ai_budget_monthly_minor" >= 0 and "fintrack"."monthly_account_setting"."ai_budget_first_cycle" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'));
--> statement-breakpoint
ALTER TABLE "fintrack"."monthly_ai_budget" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "fintrack"."monthly_ai_budget" TO fintrack_app;
--> statement-breakpoint
GRANT SELECT ON "fintrack"."monthly_ai_budget" TO fintrack_backup;
--> statement-breakpoint
CREATE POLICY "monthly_ai_budget_owner" ON "fintrack"."monthly_ai_budget" AS PERMISSIVE FOR ALL TO fintrack_app
  USING ("owner_id" = (select fintrack.current_owner_id()))
  WITH CHECK ("owner_id" = (select fintrack.current_owner_id()));
