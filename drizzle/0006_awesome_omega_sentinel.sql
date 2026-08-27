CREATE TABLE `receipt_documents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`fileKey` text NOT NULL,
	`contentType` varchar(64) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `receipt_documents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `items` ADD `receiptDocumentId` int;--> statement-breakpoint
ALTER TABLE `receipt_documents` ADD CONSTRAINT `receipt_documents_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `receipt_documents_owner_idx` ON `receipt_documents` (`userId`);--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_receiptDocumentId_receipt_documents_id_fk` FOREIGN KEY (`receiptDocumentId`) REFERENCES `receipt_documents`(`id`) ON DELETE set null ON UPDATE no action;