CREATE TABLE `receipt_analysis_history` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`receiptDocumentId` int,
	`source` enum('capture','saved_proof') NOT NULL DEFAULT 'capture',
	`merchantName` varchar(120),
	`purchaseAmount` decimal(12,2),
	`currency` varchar(3),
	`purchaseDate` date,
	`lineItems` json,
	`fieldConfidence` json NOT NULL,
	`confidence` enum('high','medium','low') NOT NULL,
	`evidence` json NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `receipt_analysis_history_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `items` ADD `customFields` json;--> statement-breakpoint
ALTER TABLE `receipt_analysis_history` ADD CONSTRAINT `receipt_analysis_history_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `receipt_analysis_history` ADD CONSTRAINT `receipt_history_document_fk` FOREIGN KEY (`receiptDocumentId`) REFERENCES `receipt_documents`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `receipt_analysis_history_owner_created_idx` ON `receipt_analysis_history` (`userId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `receipt_analysis_history_document_idx` ON `receipt_analysis_history` (`receiptDocumentId`);
