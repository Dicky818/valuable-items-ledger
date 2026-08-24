CREATE TABLE `item_photos` (
	`id` int AUTO_INCREMENT NOT NULL,
	`itemId` int NOT NULL,
	`userId` int NOT NULL,
	`imageKey` text NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `item_photos_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `item_photos` ADD CONSTRAINT `item_photos_itemId_items_id_fk` FOREIGN KEY (`itemId`) REFERENCES `items`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `item_photos` ADD CONSTRAINT `item_photos_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `item_photos_item_order_idx` ON `item_photos` (`itemId`,`sortOrder`);--> statement-breakpoint
CREATE INDEX `item_photos_owner_item_idx` ON `item_photos` (`userId`,`itemId`);