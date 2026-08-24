ALTER TABLE `categories` DROP INDEX `categories_user_name_unique`;--> statement-breakpoint
ALTER TABLE `categories` ADD `ownerKey` int DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `categories` SET `ownerKey` = `userId` WHERE `isSystem` = 0 AND `userId` IS NOT NULL;--> statement-breakpoint
UPDATE `items` AS `item`
INNER JOIN `categories` AS `duplicate` ON `item`.`categoryId` = `duplicate`.`id`
INNER JOIN (
  SELECT `name`, MIN(`id`) AS `keepId`
  FROM `categories`
  WHERE `isSystem` = 1
  GROUP BY `name`
) AS `keeper` ON `duplicate`.`name` = `keeper`.`name`
SET `item`.`categoryId` = `keeper`.`keepId`
WHERE `duplicate`.`isSystem` = 1 AND `duplicate`.`id` <> `keeper`.`keepId`;--> statement-breakpoint
DELETE `duplicate`
FROM `categories` AS `duplicate`
INNER JOIN (
  SELECT `name`, MIN(`id`) AS `keepId`
  FROM `categories`
  WHERE `isSystem` = 1
  GROUP BY `name`
) AS `keeper` ON `duplicate`.`name` = `keeper`.`name`
WHERE `duplicate`.`isSystem` = 1 AND `duplicate`.`id` <> `keeper`.`keepId`;--> statement-breakpoint
ALTER TABLE `categories` ADD CONSTRAINT `categories_owner_name_unique` UNIQUE(`ownerKey`,`name`);
