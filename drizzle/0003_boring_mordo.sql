CREATE TABLE `exchange_rates` (
	`id` int AUTO_INCREMENT NOT NULL,
	`baseCurrency` varchar(3) NOT NULL,
	`quoteCurrency` varchar(3) NOT NULL,
	`rate` decimal(18,8) NOT NULL,
	`rateDate` date NOT NULL,
	`provider` varchar(64) NOT NULL DEFAULT 'Frankfurter',
	`fetchedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `exchange_rates_id` PRIMARY KEY(`id`),
	CONSTRAINT `exchange_rate_pair_date_unique` UNIQUE(`baseCurrency`,`quoteCurrency`,`rateDate`)
);
--> statement-breakpoint
ALTER TABLE `items` ADD `warrantyExpiryDate` date;--> statement-breakpoint
ALTER TABLE `users` ADD `preferredCurrency` varchar(3) DEFAULT 'TWD' NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `warrantyReminderDays` int DEFAULT 30 NOT NULL;--> statement-breakpoint
CREATE INDEX `exchange_rate_pair_fetched_idx` ON `exchange_rates` (`baseCurrency`,`quoteCurrency`,`fetchedAt`);