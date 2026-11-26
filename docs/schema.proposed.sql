-- =============================================================================
--  Wildflour Café + Bakery — Resto OS
--  REFERENCE DDL — DOCUMENTATION ONLY. NOT EXECUTED.
-- -----------------------------------------------------------------------------
--  This file is the canonical physical schema for docs/02-database-architecture.md.
--  It exists so the architecture can be reviewed/ERD-exported before any
--  migration is written. Implementation will use Sequelize migrations that
--  produce the same structures (see doc 02 §13).
--
--  Conventions (match the existing project):
--    * Table names follow Sequelize default pluralization (existing: `Users`).
--    * Column names are camelCase (existing: `createdAt`, `updatedAt`).
--    * Engine InnoDB, charset utf8mb4, collation utf8mb4_unicode_ci.
--    * Money DECIMAL(12,2) | rates DECIMAL(6,4) | stock DECIMAL(14,3) | cost DECIMAL(12,4).
--    * No FLOAT anywhere. No cascading delete on financial/stock parents.
--    * MySQL 8.0.16+ required for CHECK constraints.
-- =============================================================================

SET NAMES utf8mb4;

-- =============================================================================
-- DOMAIN A — AUTH / RBAC
-- =============================================================================

CREATE TABLE `Roles` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`        VARCHAR(60)  NOT NULL,
  `slug`        VARCHAR(60)  NOT NULL,
  `description` VARCHAR(255) NULL,
  `isSystem`    TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_roles_name` (`name`),
  UNIQUE KEY `uq_roles_slug` (`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Permissions` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `slug`        VARCHAR(80)  NOT NULL,
  `module`      VARCHAR(40)  NOT NULL,
  `action`      VARCHAR(40)  NOT NULL,
  `description` VARCHAR(255) NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_permissions_slug` (`slug`),
  KEY `ix_permissions_module` (`module`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `RolePermissions` (
  `roleId`       INT UNSIGNED NOT NULL,
  `permissionId` INT UNSIGNED NOT NULL,
  `createdAt`    DATETIME NOT NULL,
  `updatedAt`    DATETIME NOT NULL,
  PRIMARY KEY (`roleId`, `permissionId`),
  CONSTRAINT `fk_roleperm_role`       FOREIGN KEY (`roleId`)       REFERENCES `Roles` (`id`)       ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_roleperm_permission` FOREIGN KEY (`permissionId`) REFERENCES `Permissions` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- DOMAIN B — HR (employees first: Users references Employees)
-- =============================================================================

CREATE TABLE `Departments` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`        VARCHAR(80)  NOT NULL,
  `code`        VARCHAR(20)  NOT NULL,
  `description` TEXT         NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_departments_name` (`name`),
  UNIQUE KEY `uq_departments_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Positions` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `title`          VARCHAR(80)  NOT NULL,
  `departmentId`   INT UNSIGNED NOT NULL,
  `description`    TEXT         NULL,
  `employmentType` ENUM('full_time','part_time','contract','intern') NOT NULL DEFAULT 'full_time',
  `isActive`       TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`      DATETIME     NOT NULL,
  `updatedAt`      DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_positions_title_dept` (`title`, `departmentId`),
  KEY `ix_positions_department` (`departmentId`),
  CONSTRAINT `fk_positions_department` FOREIGN KEY (`departmentId`) REFERENCES `Departments` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Employees` (
  `id`                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `employeeNo`            VARCHAR(20)  NOT NULL,
  `firstName`             VARCHAR(80)  NOT NULL,
  `lastName`              VARCHAR(80)  NOT NULL,
  `middleName`            VARCHAR(80)  NULL,
  `birthDate`             DATE         NULL,
  `gender`                ENUM('male','female','other','prefer_not_to_say') NULL,
  `phone`                 VARCHAR(30)  NULL,
  `email`                 VARCHAR(190) NULL,
  `address`               VARCHAR(255) NULL,
  `emergencyContactName`  VARCHAR(120) NULL,
  `emergencyContactPhone` VARCHAR(30)  NULL,
  `departmentId`          INT UNSIGNED NOT NULL,
  `positionId`            INT UNSIGNED NOT NULL,
  `employmentStatus`      ENUM('active','probationary','on_leave','suspended','separated') NOT NULL DEFAULT 'active',
  `hireDate`              DATE         NOT NULL,
  `separationDate`        DATE         NULL,
  `dailyRate`             DECIMAL(12,2) NULL,
  `hourlyRate`            DECIMAL(12,2) NULL,
  `sssNo`                 VARCHAR(30)  NULL,
  `tinNo`                 VARCHAR(30)  NULL,
  `philhealthNo`          VARCHAR(30)  NULL,
  `pagibigNo`             VARCHAR(30)  NULL,
  `notes`                 TEXT         NULL,
  `createdAt`             DATETIME     NOT NULL,
  `updatedAt`             DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_employees_no` (`employeeNo`),
  UNIQUE KEY `uq_employees_email` (`email`),
  KEY `ix_employees_department` (`departmentId`),
  KEY `ix_employees_position` (`positionId`),
  KEY `ix_employees_status` (`employmentStatus`),
  KEY `ix_employees_name` (`lastName`, `firstName`),
  CONSTRAINT `fk_employees_department` FOREIGN KEY (`departmentId`) REFERENCES `Departments` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_employees_position`   FOREIGN KEY (`positionId`)   REFERENCES `Positions` (`id`)   ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_employees_dates` CHECK (`separationDate` IS NULL OR `separationDate` >= `hireDate`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Users` (
  `id`                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`              VARCHAR(120) NOT NULL,
  `email`             VARCHAR(190) NOT NULL,
  `password`          VARCHAR(255) NOT NULL,
  `roleId`            INT UNSIGNED NOT NULL,
  `employeeId`        INT UNSIGNED NULL,
  `isActive`          TINYINT(1)   NOT NULL DEFAULT 1,
  `lastLoginAt`       DATETIME     NULL,
  `failedLoginCount`  TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `lockedUntil`       DATETIME     NULL,
  `passwordChangedAt` DATETIME     NULL,
  `createdAt`         DATETIME     NOT NULL,
  `updatedAt`         DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_employee` (`employeeId`),
  KEY `ix_users_role` (`roleId`),
  KEY `ix_users_active` (`isActive`),
  CONSTRAINT `fk_users_role`     FOREIGN KEY (`roleId`)     REFERENCES `Roles` (`id`)     ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_users_employee` FOREIGN KEY (`employeeId`) REFERENCES `Employees` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Migration note for the EXISTING database:
--   ALTER TABLE `Users`
--     ADD COLUMN `roleId` INT UNSIGNED NULL AFTER `password`,
--     ADD COLUMN `employeeId` INT UNSIGNED NULL AFTER `roleId`,
--     ADD COLUMN `isActive` TINYINT(1) NOT NULL DEFAULT 1,
--     ADD COLUMN `lastLoginAt` DATETIME NULL,
--     ADD COLUMN `failedLoginCount` TINYINT UNSIGNED NOT NULL DEFAULT 0,
--     ADD COLUMN `lockedUntil` DATETIME NULL,
--     ADD COLUMN `passwordChangedAt` DATETIME NULL;
--   -- backfill roleId for pre-existing rows, then make it NOT NULL + add FKs.
--   -- add UNIQUE(email) only after de-duplicating existing emails.
--   -- `employeeId` is deliberately nullable: admins may not be staff.
-- -----------------------------------------------------------------------------

CREATE TABLE `Attendance` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `employeeId`   INT UNSIGNED NOT NULL,
  `workDate`     DATE         NOT NULL,
  `timeIn`       DATETIME     NULL,
  `timeOut`      DATETIME     NULL,
  `hoursWorked`  DECIMAL(6,2) NULL,
  `status`       ENUM('present','late','absent','on_leave','holiday','rest_day') NOT NULL DEFAULT 'present',
  `source`       ENUM('manual','biometric','pos_shift') NOT NULL DEFAULT 'manual',
  `notes`        VARCHAR(255) NULL,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_attendance_employee_day` (`employeeId`, `workDate`),
  KEY `ix_attendance_day_status` (`workDate`, `status`),
  CONSTRAINT `fk_attendance_employee` FOREIGN KEY (`employeeId`) REFERENCES `Employees` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `chk_attendance_times` CHECK (`timeOut` IS NULL OR `timeIn` IS NULL OR `timeOut` >= `timeIn`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Shifts` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `employeeId` INT UNSIGNED NOT NULL,
  `shiftDate`  DATE         NOT NULL,
  `startTime`  TIME         NOT NULL,
  `endTime`    TIME         NOT NULL,
  `station`    VARCHAR(60)  NULL,
  `status`     ENUM('scheduled','completed','absent','no_show','cancelled') NOT NULL DEFAULT 'scheduled',
  `createdBy`  INT UNSIGNED NULL,
  `notes`      VARCHAR(255) NULL,
  `createdAt`  DATETIME     NOT NULL,
  `updatedAt`  DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_shifts_date_status` (`shiftDate`, `status`),
  KEY `ix_shifts_employee_date` (`employeeId`, `shiftDate`),
  CONSTRAINT `fk_shifts_employee` FOREIGN KEY (`employeeId`) REFERENCES `Employees` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_shifts_created_by` FOREIGN KEY (`createdBy`) REFERENCES `Users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_shifts_time` CHECK (`endTime` > `startTime`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `LeaveTypes` (
  `id`               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`             VARCHAR(60)  NOT NULL,
  `isPaid`           TINYINT(1)   NOT NULL DEFAULT 1,
  `defaultDays`      DECIMAL(5,1) NULL,
  `requiresDocument` TINYINT(1)   NOT NULL DEFAULT 0,
  `createdAt`        DATETIME     NOT NULL,
  `updatedAt`        DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_leavetypes_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `LeaveRequests` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `employeeId`   INT UNSIGNED NOT NULL,
  `leaveTypeId`  INT UNSIGNED NOT NULL,
  `startDate`    DATE         NOT NULL,
  `endDate`      DATE         NOT NULL,
  `daysCount`    DECIMAL(5,1) NOT NULL,
  `reason`       TEXT         NULL,
  `status`       ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  `reviewedBy`   INT UNSIGNED NULL,
  `reviewedAt`   DATETIME     NULL,
  `reviewNotes`  VARCHAR(255) NULL,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_leaverequests_status_start` (`status`, `startDate`),
  KEY `ix_leaverequests_employee` (`employeeId`),
  CONSTRAINT `fk_leaverequests_employee` FOREIGN KEY (`employeeId`)  REFERENCES `Employees` (`id`)  ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_leaverequests_type`     FOREIGN KEY (`leaveTypeId`) REFERENCES `LeaveTypes` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_leaverequests_reviewer` FOREIGN KEY (`reviewedBy`)  REFERENCES `Users` (`id`)      ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_leaverequests_range` CHECK (`endDate` >= `startDate` AND `daysCount` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `CashierShifts` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `employeeId`   INT UNSIGNED NOT NULL,
  `userId`       INT UNSIGNED NOT NULL,
  `terminal`     VARCHAR(40)  NOT NULL,
  `status`       ENUM('open','closed','reconciled') NOT NULL DEFAULT 'open',
  `openedAt`     DATETIME     NOT NULL,
  `closedAt`     DATETIME     NULL,
  `openingFloat` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `closingCount` DECIMAL(12,2) NULL,
  `expectedCash` DECIMAL(12,2) NULL,
  `variance`     DECIMAL(12,2) NULL,
  `notes`        VARCHAR(255) NULL,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  -- DB-level guarantee: at most one OPEN shift per user per terminal.
  `activeShiftKey` VARCHAR(80) GENERATED ALWAYS AS
      (CASE WHEN `status` = 'open' THEN CONCAT(`userId`, '@', `terminal`) END) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cashiershifts_active` (`activeShiftKey`),
  KEY `ix_cashiershifts_employee` (`employeeId`),
  KEY `ix_cashiershifts_opened` (`openedAt`),
  CONSTRAINT `fk_cashiershifts_employee` FOREIGN KEY (`employeeId`) REFERENCES `Employees` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_cashiershifts_user`     FOREIGN KEY (`userId`)     REFERENCES `Users` (`id`)     ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_cashiershifts_closed` CHECK (`status` = 'open' OR `closedAt` IS NOT NULL),
  CONSTRAINT `chk_cashiershifts_amounts` CHECK (`openingFloat` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- DOMAIN C — GUESTS / TABLES / RESERVATIONS
-- =============================================================================

CREATE TABLE `Guests` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `firstName`      VARCHAR(80)  NOT NULL,
  `lastName`       VARCHAR(80)  NOT NULL,
  `email`          VARCHAR(190) NULL,
  `phone`          VARCHAR(30)  NULL,
  `notes`          TEXT         NULL,
  `marketingOptIn` TINYINT(1)   NOT NULL DEFAULT 0,
  `isBlacklisted`  TINYINT(1)   NOT NULL DEFAULT 0,
  `userId`         INT UNSIGNED NULL,
  `createdAt`      DATETIME     NOT NULL,
  `updatedAt`      DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_guests_name` (`lastName`, `firstName`),
  KEY `ix_guests_phone` (`phone`),
  KEY `ix_guests_email` (`email`),
  CONSTRAINT `fk_guests_user` FOREIGN KEY (`userId`) REFERENCES `Users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Tables` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `label`        VARCHAR(20)  NOT NULL,
  `capacity`     TINYINT UNSIGNED NOT NULL,
  `minCapacity`  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `zone`         ENUM('main_dining','bakery_counter','bar','private','terrace') NOT NULL DEFAULT 'main_dining',
  `shape`        ENUM('round','square','rect','bar') NOT NULL DEFAULT 'square',
  `isCombinable` TINYINT(1)   NOT NULL DEFAULT 0,
  `status`       ENUM('active','out_of_service') NOT NULL DEFAULT 'active',
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tables_label` (`label`),
  CONSTRAINT `chk_tables_capacity` CHECK (`capacity` > 0 AND `minCapacity` >= 1 AND `minCapacity` <= `capacity`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Reservations` (
  `id`                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `code`               VARCHAR(20)  NOT NULL,
  `guestId`            INT UNSIGNED NOT NULL,
  `partySize`          SMALLINT UNSIGNED NOT NULL,
  `reservationDate`    DATE         NOT NULL,
  `startTime`          TIME         NOT NULL,
  `endTime`            TIME         NOT NULL,
  `durationMinutes`    SMALLINT UNSIGNED NOT NULL DEFAULT 90,
  `status`             ENUM('pending','confirmed','seated','completed','cancelled','no_show') NOT NULL DEFAULT 'pending',
  `source`             ENUM('phone','walk_in','website','host','email') NOT NULL DEFAULT 'host',
  `tablePreference`    VARCHAR(120) NULL,
  `specialRequests`    TEXT         NULL,
  `internalNotes`      TEXT         NULL,
  `createdBy`          INT UNSIGNED NULL,
  `confirmedAt`        DATETIME     NULL,
  `seatedAt`           DATETIME     NULL,
  `completedAt`        DATETIME     NULL,
  `cancelledAt`        DATETIME     NULL,
  `cancellationReason` VARCHAR(255) NULL,
  `createdAt`          DATETIME     NOT NULL,
  `updatedAt`          DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_reservations_code` (`code`),
  KEY `ix_reservations_date_status` (`reservationDate`, `status`),
  KEY `ix_reservations_guest` (`guestId`),
  KEY `ix_reservations_window` (`reservationDate`, `startTime`, `endTime`),
  CONSTRAINT `fk_reservations_guest`  FOREIGN KEY (`guestId`)   REFERENCES `Guests` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_reservations_author` FOREIGN KEY (`createdBy`) REFERENCES `Users` (`id`)  ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_reservations_party` CHECK (`partySize` > 0),
  CONSTRAINT `chk_reservations_time`  CHECK (`endTime` > `startTime` AND `durationMinutes` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ReservationTables` (
  `reservationId` INT UNSIGNED NOT NULL,
  `tableId`       INT UNSIGNED NOT NULL,
  `createdAt`     DATETIME NOT NULL,
  `updatedAt`     DATETIME NOT NULL,
  PRIMARY KEY (`reservationId`, `tableId`),
  KEY `ix_reservationtables_table` (`tableId`),
  CONSTRAINT `fk_reservationtables_reservation` FOREIGN KEY (`reservationId`) REFERENCES `Reservations` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_reservationtables_table`       FOREIGN KEY (`tableId`)       REFERENCES `Tables` (`id`)       ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ReservationStatusHistories` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `reservationId` INT UNSIGNED NOT NULL,
  `fromStatus`    ENUM('pending','confirmed','seated','completed','cancelled','no_show') NULL,
  `toStatus`      ENUM('pending','confirmed','seated','completed','cancelled','no_show') NOT NULL,
  `changedBy`     INT UNSIGNED NULL,
  `reason`        VARCHAR(255) NULL,
  `createdAt`     DATETIME     NOT NULL,
  `updatedAt`     DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_resstatus_reservation` (`reservationId`, `createdAt`),
  CONSTRAINT `fk_resstatus_reservation` FOREIGN KEY (`reservationId`) REFERENCES `Reservations` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_resstatus_user`        FOREIGN KEY (`changedBy`)     REFERENCES `Users` (`id`)        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- DOMAIN D — MENU / POS
-- =============================================================================

CREATE TABLE `MenuCategories` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`        VARCHAR(80)  NOT NULL,
  `slug`        VARCHAR(80)  NOT NULL,
  `description` TEXT         NULL,
  `imagePath`   VARCHAR(255) NULL,
  `sortOrder`   SMALLINT     NOT NULL DEFAULT 0,
  `isActive`    TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_menucategories_slug` (`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `TaxRates` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`          VARCHAR(60)  NOT NULL,
  `rate`          DECIMAL(6,4) NOT NULL,
  `isInclusive`   TINYINT(1)   NOT NULL DEFAULT 1,
  `isDefault`     TINYINT(1)   NOT NULL DEFAULT 0,
  `effectiveFrom` DATE         NULL,
  `isActive`      TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`     DATETIME     NOT NULL,
  `updatedAt`     DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_taxrates_rate` CHECK (`rate` >= 0 AND `rate` <= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `MenuItems` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `sku`            VARCHAR(40)  NOT NULL,
  `name`           VARCHAR(120) NOT NULL,
  `categoryId`     INT UNSIGNED NOT NULL,
  `description`    TEXT         NULL,
  `basePrice`      DECIMAL(12,2) NOT NULL,
  `costPrice`      DECIMAL(12,2) NULL,
  `imagePath`      VARCHAR(255) NULL,
  `isAvailable`    TINYINT(1)   NOT NULL DEFAULT 1,
  `isActive`       TINYINT(1)   NOT NULL DEFAULT 1,
  `isTaxable`      TINYINT(1)   NOT NULL DEFAULT 1,
  `taxRateId`      INT UNSIGNED NULL,
  `kitchenSection` ENUM('kitchen','bakery','bar','none') NOT NULL DEFAULT 'kitchen',
  `sortOrder`      SMALLINT     NOT NULL DEFAULT 0,
  `createdAt`      DATETIME     NOT NULL,
  `updatedAt`      DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_menuitems_sku` (`sku`),
  KEY `ix_menuitems_category_sort` (`categoryId`, `sortOrder`),
  KEY `ix_menuitems_active_available` (`isActive`, `isAvailable`),
  KEY `ix_menuitems_name` (`name`),
  CONSTRAINT `fk_menuitems_category` FOREIGN KEY (`categoryId`) REFERENCES `MenuCategories` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_menuitems_taxrate`  FOREIGN KEY (`taxRateId`)  REFERENCES `TaxRates` (`id`)      ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_menuitems_price` CHECK (`basePrice` >= 0 AND (`costPrice` IS NULL OR `costPrice` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ModifierGroups` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`          VARCHAR(80)  NOT NULL,
  `selectionType` ENUM('single','multiple') NOT NULL DEFAULT 'single',
  `minSelect`     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `maxSelect`     TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `isRequired`    TINYINT(1)   NOT NULL DEFAULT 0,
  `createdAt`     DATETIME     NOT NULL,
  `updatedAt`     DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_modifiergroups_select` CHECK (`maxSelect` >= `minSelect` AND `minSelect` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ModifierOptions` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `groupId`      INT UNSIGNED NOT NULL,
  `name`         VARCHAR(80)  NOT NULL,
  `priceDelta`   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `isActive`     TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_modifieroptions_group_name` (`groupId`, `name`),
  CONSTRAINT `fk_modifieroptions_group` FOREIGN KEY (`groupId`) REFERENCES `ModifierGroups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `MenuItemModifierGroups` (
  `menuItemId`      INT UNSIGNED NOT NULL,
  `modifierGroupId` INT UNSIGNED NOT NULL,
  `sortOrder`       SMALLINT NOT NULL DEFAULT 0,
  `createdAt`       DATETIME NOT NULL,
  `updatedAt`       DATETIME NOT NULL,
  PRIMARY KEY (`menuItemId`, `modifierGroupId`),
  KEY `ix_mimodgroups_group` (`modifierGroupId`),
  CONSTRAINT `fk_mimodgroups_item`  FOREIGN KEY (`menuItemId`)      REFERENCES `MenuItems` (`id`)      ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_mimodgroups_group` FOREIGN KEY (`modifierGroupId`) REFERENCES `ModifierGroups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Discounts` (
  `id`                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`               VARCHAR(80)  NOT NULL,
  `code`               VARCHAR(40)  NULL,
  `type`               ENUM('percent','amount') NOT NULL,
  `value`              DECIMAL(12,2) NOT NULL,
  `appliesTo`          ENUM('order','item') NOT NULL DEFAULT 'order',
  `requiresApproval`   TINYINT(1)   NOT NULL DEFAULT 0,
  `validFrom`          DATE         NULL,
  `validTo`            DATE         NULL,
  `isActive`           TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`          DATETIME     NOT NULL,
  `updatedAt`          DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_discounts_code` (`code`),
  CONSTRAINT `chk_discounts_value` CHECK (`value` >= 0 AND (`type` <> 'percent' OR `value` <= 100)),
  CONSTRAINT `chk_discounts_dates` CHECK (`validTo` IS NULL OR `validFrom` IS NULL OR `validTo` >= `validFrom`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Orders` (
  `id`                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `orderNo`             VARCHAR(24)  NOT NULL,
  `orderType`           ENUM('dine_in','takeaway','delivery') NOT NULL,
  `status`              ENUM('draft','open','sent_to_kitchen','served','completed','voided','refunded') NOT NULL DEFAULT 'open',
  `reservationId`       INT UNSIGNED NULL,
  `tableId`             INT UNSIGNED NULL,
  `guestId`             INT UNSIGNED NULL,
  `cashierShiftId`      INT UNSIGNED NOT NULL,
  `createdBy`           INT UNSIGNED NOT NULL,
  `subtotal`            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `discountTotal`       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `taxTotal`            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `serviceCharge`       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `grandTotal`          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `amountTendered`      DECIMAL(12,2) NULL,
  `changeDue`           DECIMAL(12,2) NULL,
  `paymentStatus`       ENUM('unpaid','partial','paid','refunded') NOT NULL DEFAULT 'unpaid',
  `inventoryState`      ENUM('pending','deducted','partial','restored') NOT NULL DEFAULT 'pending',
  `specialInstructions` TEXT         NULL,
  `openedAt`            DATETIME     NOT NULL,
  `closedAt`            DATETIME     NULL,
  `voidReason`          VARCHAR(255) NULL,
  `voidedBy`            INT UNSIGNED NULL,
  `createdAt`           DATETIME     NOT NULL,
  `updatedAt`           DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_orders_no` (`orderNo`),
  KEY `ix_orders_status_created` (`status`, `createdAt`),
  KEY `ix_orders_cashier_shift` (`cashierShiftId`),
  KEY `ix_orders_reservation` (`reservationId`),
  KEY `ix_orders_table` (`tableId`),
  KEY `ix_orders_payment_status` (`paymentStatus`),
  CONSTRAINT `fk_orders_reservation` FOREIGN KEY (`reservationId`)  REFERENCES `Reservations` (`id`)  ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_orders_table`       FOREIGN KEY (`tableId`)        REFERENCES `Tables` (`id`)        ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_orders_guest`       FOREIGN KEY (`guestId`)        REFERENCES `Guests` (`id`)        ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_orders_shift`       FOREIGN KEY (`cashierShiftId`) REFERENCES `CashierShifts` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_orders_author`      FOREIGN KEY (`createdBy`)      REFERENCES `Users` (`id`)         ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_orders_voider`      FOREIGN KEY (`voidedBy`)       REFERENCES `Users` (`id`)         ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_orders_totals` CHECK (`subtotal` >= 0 AND `discountTotal` >= 0 AND `taxTotal` >= 0
        AND `serviceCharge` >= 0 AND `grandTotal` >= 0),
  CONSTRAINT `chk_orders_dinein_table` CHECK (`orderType` <> 'dine_in' OR `tableId` IS NOT NULL OR `reservationId` IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `OrderItems` (
  `id`                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `orderId`             INT UNSIGNED NOT NULL,
  `menuItemId`          INT UNSIGNED NOT NULL,
  `nameSnapshot`        VARCHAR(120) NOT NULL,
  `unitPrice`           DECIMAL(12,2) NOT NULL,
  `quantity`            SMALLINT UNSIGNED NOT NULL,
  `lineDiscount`        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `lineTax`             DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `lineTotal`           DECIMAL(12,2) NOT NULL,
  `specialInstructions` VARCHAR(255) NULL,
  `status`              ENUM('active','voided') NOT NULL DEFAULT 'active',
  `voidReason`          VARCHAR(255) NULL,
  `voidedBy`            INT UNSIGNED NULL,
  `recipeStatus`        ENUM('mapped','missing','not_tracked') NOT NULL DEFAULT 'mapped',
  `createdAt`           DATETIME     NOT NULL,
  `updatedAt`           DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_orderitems_order` (`orderId`),
  KEY `ix_orderitems_item` (`menuItemId`),
  CONSTRAINT `fk_orderitems_order`  FOREIGN KEY (`orderId`)    REFERENCES `Orders` (`id`)    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_orderitems_item`   FOREIGN KEY (`menuItemId`) REFERENCES `MenuItems` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_orderitems_voider` FOREIGN KEY (`voidedBy`)   REFERENCES `Users` (`id`)     ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_orderitems_qty` CHECK (`quantity` > 0),
  CONSTRAINT `chk_orderitems_money` CHECK (`unitPrice` >= 0 AND `lineDiscount` >= 0 AND `lineTax` >= 0 AND `lineTotal` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `OrderItemModifiers` (
  `id`               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `orderItemId`      INT UNSIGNED NOT NULL,
  `modifierOptionId` INT UNSIGNED NOT NULL,
  `nameSnapshot`     VARCHAR(80)  NOT NULL,
  `priceDelta`       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `quantity`         TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `createdAt`        DATETIME     NOT NULL,
  `updatedAt`        DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_orderitemmods_item` (`orderItemId`),
  CONSTRAINT `fk_orderitemmods_orderitem` FOREIGN KEY (`orderItemId`)      REFERENCES `OrderItems` (`id`)    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_orderitemmods_option`    FOREIGN KEY (`modifierOptionId`) REFERENCES `ModifierOptions` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_orderitemmods_qty` CHECK (`quantity` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Payments` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `orderId`     INT UNSIGNED NOT NULL,
  `method`      ENUM('cash','card_terminal','gcash','maya','bank_transfer','gift_card') NOT NULL,
  `amount`      DECIMAL(12,2) NOT NULL,
  `referenceNo` VARCHAR(80)  NULL,
  `status`      ENUM('recorded','voided','refunded') NOT NULL DEFAULT 'recorded',
  `receivedBy`  INT UNSIGNED NOT NULL,
  `paidAt`      DATETIME     NOT NULL,
  `notes`       VARCHAR(255) NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_payments_order` (`orderId`),
  KEY `ix_payments_paid_at` (`paidAt`),
  CONSTRAINT `fk_payments_order`    FOREIGN KEY (`orderId`)    REFERENCES `Orders` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_payments_receiver` FOREIGN KEY (`receivedBy`) REFERENCES `Users` (`id`)  ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_payments_amount` CHECK (`amount` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Refunds` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `paymentId`   INT UNSIGNED NOT NULL,
  `orderId`     INT UNSIGNED NOT NULL,
  `amount`      DECIMAL(12,2) NOT NULL,
  `reason`      TEXT         NULL,
  `status`      ENUM('pending','approved','completed','rejected') NOT NULL DEFAULT 'pending',
  `requestedBy` INT UNSIGNED NOT NULL,
  `approvedBy`  INT UNSIGNED NULL,
  `approvedAt`  DATETIME     NULL,
  `completedAt` DATETIME     NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_refunds_order` (`orderId`),
  KEY `ix_refunds_payment` (`paymentId`),
  CONSTRAINT `fk_refunds_payment`    FOREIGN KEY (`paymentId`)   REFERENCES `Payments` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_refunds_order`      FOREIGN KEY (`orderId`)     REFERENCES `Orders` (`id`)   ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_refunds_requester`  FOREIGN KEY (`requestedBy`) REFERENCES `Users` (`id`)    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_refunds_approver`   FOREIGN KEY (`approvedBy`)  REFERENCES `Users` (`id`)    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_refunds_amount` CHECK (`amount` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Receipts` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `orderId`       INT UNSIGNED NOT NULL,
  `receiptNo`     VARCHAR(30)  NOT NULL,
  `issuedAt`      DATETIME     NOT NULL,
  `issuedBy`      INT UNSIGNED NOT NULL,
  `payload`       JSON         NOT NULL,
  `reprintCount`  SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  `createdAt`     DATETIME     NOT NULL,
  `updatedAt`     DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_receipts_order` (`orderId`),
  UNIQUE KEY `uq_receipts_no` (`receiptNo`),
  CONSTRAINT `fk_receipts_order`   FOREIGN KEY (`orderId`)  REFERENCES `Orders` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_receipts_issuer`  FOREIGN KEY (`issuedBy`) REFERENCES `Users` (`id`)  ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- DOMAIN E — INVENTORY
-- =============================================================================

CREATE TABLE `Units` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`       VARCHAR(30)  NOT NULL,
  `abbreviation` VARCHAR(10) NOT NULL,
  `type`       ENUM('weight','volume','count') NOT NULL,
  `baseFactor` DECIMAL(14,6) NOT NULL DEFAULT 1.000000,
  `createdAt`  DATETIME     NOT NULL,
  `updatedAt`  DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_units_abbreviation` (`abbreviation`),
  CONSTRAINT `chk_units_factor` CHECK (`baseFactor` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Ingredients` (
  `id`              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `sku`             VARCHAR(40)  NOT NULL,
  `name`            VARCHAR(120) NOT NULL,
  `category`        ENUM('produce','dairy','flour_grains','meat_seafood','bakery','beverage','packaging','cleaning','other') NOT NULL DEFAULT 'other',
  `unitId`          INT UNSIGNED NOT NULL,
  `currentStock`    DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `reorderLevel`    DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `reorderQuantity` DECIMAL(14,3) NULL,
  `unitCost`        DECIMAL(12,4) NULL,
  `isTracked`       TINYINT(1)   NOT NULL DEFAULT 1,
  `isActive`        TINYINT(1)   NOT NULL DEFAULT 1,
  `createdAt`       DATETIME     NOT NULL,
  `updatedAt`       DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ingredients_sku` (`sku`),
  UNIQUE KEY `uq_ingredients_name_unit` (`name`, `unitId`),
  KEY `ix_ingredients_category` (`category`),
  KEY `ix_ingredients_low_stock` (`currentStock`, `reorderLevel`),
  CONSTRAINT `fk_ingredients_unit` FOREIGN KEY (`unitId`) REFERENCES `Units` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_ingredients_stock` CHECK (`reorderLevel` >= 0 AND (`reorderQuantity` IS NULL OR `reorderQuantity` > 0)),
  CONSTRAINT `chk_ingredients_cost` CHECK (`unitCost` IS NULL OR `unitCost` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Suppliers` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`          VARCHAR(160) NOT NULL,
  `contactPerson` VARCHAR(120) NULL,
  `phone`         VARCHAR(30)  NULL,
  `email`         VARCHAR(190) NULL,
  `address`       VARCHAR(255) NULL,
  `paymentTerms`  VARCHAR(80)  NULL,
  `leadTimeDays`  TINYINT UNSIGNED NULL,
  `isActive`      TINYINT(1)   NOT NULL DEFAULT 1,
  `notes`         TEXT         NULL,
  `createdAt`     DATETIME     NOT NULL,
  `updatedAt`     DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_suppliers_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `SupplierIngredients` (
  `supplierId`   INT UNSIGNED NOT NULL,
  `ingredientId` INT UNSIGNED NOT NULL,
  `supplierSku`  VARCHAR(60)  NULL,
  `lastUnitCost` DECIMAL(12,4) NULL,
  `isPreferred`  TINYINT(1)   NOT NULL DEFAULT 0,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`supplierId`, `ingredientId`),
  KEY `ix_supplieringredients_ingredient` (`ingredientId`),
  CONSTRAINT `fk_supplieringredients_supplier`   FOREIGN KEY (`supplierId`)   REFERENCES `Suppliers` (`id`)   ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_supplieringredients_ingredient` FOREIGN KEY (`ingredientId`) REFERENCES `Ingredients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Recipes` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `menuItemId`   INT UNSIGNED NOT NULL,
  `ingredientId` INT UNSIGNED NOT NULL,
  `quantity`     DECIMAL(14,3) NOT NULL,
  `unitId`       INT UNSIGNED NOT NULL,
  `yieldNote`    VARCHAR(120) NULL,
  `isOptional`   TINYINT(1)   NOT NULL DEFAULT 0,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_recipes_item_ingredient` (`menuItemId`, `ingredientId`),
  KEY `ix_recipes_ingredient` (`ingredientId`),
  CONSTRAINT `fk_recipes_item`       FOREIGN KEY (`menuItemId`)   REFERENCES `MenuItems` (`id`)   ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_recipes_ingredient` FOREIGN KEY (`ingredientId`) REFERENCES `Ingredients` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_recipes_unit`       FOREIGN KEY (`unitId`)       REFERENCES `Units` (`id`)       ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_recipes_qty` CHECK (`quantity` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `StockReceipts` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `receiptNo`   VARCHAR(30)  NOT NULL,
  `supplierId`  INT UNSIGNED NOT NULL,
  `invoiceNo`   VARCHAR(80)  NULL,
  `receivedBy`  INT UNSIGNED NOT NULL,
  `receivedAt`  DATETIME     NOT NULL,
  `totalCost`   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `status`      ENUM('draft','posted','voided') NOT NULL DEFAULT 'draft',
  `notes`       TEXT         NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stockreceipts_no` (`receiptNo`),
  KEY `ix_stockreceipts_supplier` (`supplierId`),
  CONSTRAINT `fk_stockreceipts_supplier` FOREIGN KEY (`supplierId`) REFERENCES `Suppliers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_stockreceipts_receiver` FOREIGN KEY (`receivedBy`) REFERENCES `Users` (`id`)    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_stockreceipts_total` CHECK (`totalCost` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `StockReceiptItems` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `stockReceiptId` INT UNSIGNED NOT NULL,
  `ingredientId`   INT UNSIGNED NOT NULL,
  `quantity`       DECIMAL(14,3) NOT NULL,
  `unitCost`       DECIMAL(12,4) NOT NULL,
  `lineTotal`      DECIMAL(12,2) NOT NULL,
  `createdAt`      DATETIME     NOT NULL,
  `updatedAt`      DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_stockreceiptitems_receipt` (`stockReceiptId`),
  KEY `ix_stockreceiptitems_ingredient` (`ingredientId`),
  CONSTRAINT `fk_stockreceiptitems_receipt`    FOREIGN KEY (`stockReceiptId`) REFERENCES `StockReceipts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_stockreceiptitems_ingredient` FOREIGN KEY (`ingredientId`)   REFERENCES `Ingredients` (`id`)   ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_stockreceiptitems_qty` CHECK (`quantity` > 0 AND `unitCost` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `StockAdjustments` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `adjustmentNo` VARCHAR(30)  NOT NULL,
  `reason`       ENUM('damage','expiry','theft','correction','recount','other') NOT NULL,
  `status`       ENUM('draft','approved','posted','voided') NOT NULL DEFAULT 'draft',
  `requestedBy`  INT UNSIGNED NOT NULL,
  `approvedBy`   INT UNSIGNED NULL,
  `approvedAt`   DATETIME     NULL,
  `notes`        TEXT         NULL,
  `createdAt`    DATETIME     NOT NULL,
  `updatedAt`    DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stockadjustments_no` (`adjustmentNo`),
  CONSTRAINT `fk_stockadjustments_requester` FOREIGN KEY (`requestedBy`) REFERENCES `Users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_stockadjustments_approver`  FOREIGN KEY (`approvedBy`)  REFERENCES `Users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `StockAdjustmentItems` (
  `id`                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `stockAdjustmentId` INT UNSIGNED NOT NULL,
  `ingredientId`      INT UNSIGNED NOT NULL,
  `quantityDelta`     DECIMAL(14,3) NOT NULL,
  `notes`             VARCHAR(255) NULL,
  `createdAt`         DATETIME     NOT NULL,
  `updatedAt`         DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_stockadjustmentitems_adjustment` (`stockAdjustmentId`),
  CONSTRAINT `fk_stockadjustmentitems_adjustment` FOREIGN KEY (`stockAdjustmentId`) REFERENCES `StockAdjustments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_stockadjustmentitems_ingredient`  FOREIGN KEY (`ingredientId`)     REFERENCES `Ingredients` (`id`)      ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_stockadjustmentitems_delta` CHECK (`quantityDelta` <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `WasteLogs` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `wasteNo`     VARCHAR(30)  NOT NULL,
  `ingredientId` INT UNSIGNED NOT NULL,
  `quantity`    DECIMAL(14,3) NOT NULL,
  `reason`      ENUM('spoilage','expired','breakage','prep_error','other') NOT NULL,
  `costImpact`  DECIMAL(12,2) NULL,
  `recordedBy`  INT UNSIGNED NOT NULL,
  `recordedAt`  DATETIME     NOT NULL,
  `notes`       VARCHAR(255) NULL,
  `createdAt`   DATETIME     NOT NULL,
  `updatedAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wastelogs_no` (`wasteNo`),
  KEY `ix_wastelogs_ingredient` (`ingredientId`),
  KEY `ix_wastelogs_recorded` (`recordedAt`),
  CONSTRAINT `fk_wastelogs_ingredient` FOREIGN KEY (`ingredientId`) REFERENCES `Ingredients` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_wastelogs_recorder`  FOREIGN KEY (`recordedBy`)  REFERENCES `Users` (`id`)       ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_wastelogs_qty` CHECK (`quantity` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `InventoryCounts` (
  `id`        INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `countNo`   VARCHAR(30)  NOT NULL,
  `status`    ENUM('draft','finalized','voided') NOT NULL DEFAULT 'draft',
  `countedBy` INT UNSIGNED NOT NULL,
  `countedAt` DATETIME     NOT NULL,
  `notes`     TEXT         NULL,
  `createdAt` DATETIME     NOT NULL,
  `updatedAt` DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_inventorycounts_no` (`countNo`),
  CONSTRAINT `fk_inventorycounts_counter` FOREIGN KEY (`countedBy`) REFERENCES `Users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `InventoryCountItems` (
  `id`                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `inventoryCountId`  INT UNSIGNED NOT NULL,
  `ingredientId`      INT UNSIGNED NOT NULL,
  `systemQty`         DECIMAL(14,3) NOT NULL,
  `countedQty`        DECIMAL(14,3) NOT NULL,
  `variance`          DECIMAL(14,3) GENERATED ALWAYS AS (`countedQty` - `systemQty`) STORED,
  `createdAt`         DATETIME     NOT NULL,
  `updatedAt`         DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_inventorycountitems_count_ingredient` (`inventoryCountId`, `ingredientId`),
  KEY `ix_inventorycountitems_ingredient` (`ingredientId`),
  CONSTRAINT `fk_inventorycountitems_count`      FOREIGN KEY (`inventoryCountId`) REFERENCES `InventoryCounts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_inventorycountitems_ingredient` FOREIGN KEY (`ingredientId`)     REFERENCES `Ingredients` (`id`)    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_inventorycountitems_qty` CHECK (`countedQty` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The inventory ledger. Append-only. Source of truth for audit + reconstruction.
CREATE TABLE `StockMovements` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `ingredientId`   INT UNSIGNED NOT NULL,
  `type`           ENUM('receipt','sale_deduction','sale_restoration','adjustment','waste','count_correction','opening') NOT NULL,
  `quantityChange` DECIMAL(14,3) NOT NULL,
  `balanceAfter`   DECIMAL(14,3) NOT NULL,
  `unitCost`       DECIMAL(12,4) NULL,
  `referenceType`  ENUM('order','order_item','stock_receipt','adjustment','waste_log','inventory_count','manual') NOT NULL,
  `referenceId`    INT UNSIGNED NOT NULL,
  `orderId`        INT UNSIGNED NULL,
  `orderItemId`    INT UNSIGNED NULL,
  `performedBy`    INT UNSIGNED NOT NULL,
  `notes`          VARCHAR(255) NULL,
  `createdAt`      DATETIME     NOT NULL,
  `updatedAt`      DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_stockmovements_ingredient_created` (`ingredientId`, `createdAt`),
  KEY `ix_stockmovements_order` (`orderId`),
  KEY `ix_stockmovements_reference` (`referenceType`, `referenceId`),
  -- Idempotency: a given order item can be deducted / restored at most once per reference.
  UNIQUE KEY `uq_stockmovements_idempotency` (`orderItemId`, `type`, `referenceId`),
  CONSTRAINT `fk_stockmovements_ingredient` FOREIGN KEY (`ingredientId`) REFERENCES `Ingredients` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_stockmovements_order`      FOREIGN KEY (`orderId`)      REFERENCES `Orders` (`id`)      ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_stockmovements_orderitem`  FOREIGN KEY (`orderItemId`)  REFERENCES `OrderItems` (`id`)  ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_stockmovements_actor`      FOREIGN KEY (`performedBy`)  REFERENCES `Users` (`id`)       ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `chk_stockmovements_change` CHECK (`quantityChange` <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- DOMAIN F — AUDIT / SETTINGS
-- =============================================================================

CREATE TABLE `AuditLogs` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `userId`      INT UNSIGNED NULL,
  `action`      VARCHAR(60)  NOT NULL,
  `module`      VARCHAR(40)  NOT NULL,
  `entityType`  VARCHAR(60)  NOT NULL,
  `entityId`    INT UNSIGNED NULL,
  `beforeState` JSON         NULL,
  `afterState`  JSON         NULL,
  `ipAddress`   VARCHAR(45)  NULL,
  `userAgent`   VARCHAR(255) NULL,
  `createdAt`   DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_auditlogs_entity` (`entityType`, `entityId`),
  KEY `ix_auditlogs_user_created` (`userId`, `createdAt`),
  KEY `ix_auditlogs_module_created` (`module`, `createdAt`),
  CONSTRAINT `fk_auditlogs_user` FOREIGN KEY (`userId`) REFERENCES `Users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `Settings` (
  `key`       VARCHAR(80)  NOT NULL,
  `value`     TEXT         NULL,
  `type`      ENUM('string','integer','decimal','boolean','json') NOT NULL DEFAULT 'string',
  `group`     VARCHAR(40)  NOT NULL DEFAULT 'general',
  `label`     VARCHAR(120) NULL,
  `updatedBy` INT UNSIGNED NULL,
  `createdAt` DATETIME     NOT NULL,
  `updatedAt` DATETIME     NOT NULL,
  PRIMARY KEY (`key`),
  KEY `ix_settings_group` (`group`),
  CONSTRAINT `fk_settings_updater` FOREIGN KEY (`updatedBy`) REFERENCES `Users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `OpeningHours` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `dayOfWeek`  TINYINT UNSIGNED NOT NULL,
  `openTime`   TIME         NULL,
  `closeTime`  TIME         NULL,
  `isClosed`   TINYINT(1)   NOT NULL DEFAULT 0,
  `note`       VARCHAR(120) NULL,
  `createdAt`  DATETIME     NOT NULL,
  `updatedAt`  DATETIME     NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_openinghours_day` (`dayOfWeek`),
  CONSTRAINT `chk_openinghours_day` CHECK (`dayOfWeek` BETWEEN 0 AND 6),
  CONSTRAINT `chk_openinghours_times` CHECK (`isClosed` = 1 OR (`openTime` IS NOT NULL AND `closeTime` IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- SEED SHAPE (values live in database/seeders; all menu prices/items are SAMPLE)
-- =============================================================================
-- Roles:          host, cashier, inventory_staff, hr_staff, manager, administrator
-- Permissions:    see docs/04-implementation-roadmap.md §4 matrix
-- Units:          g, kg, ml, L, pc
-- Departments:    Kitchen, Front of House, Bakery, Bar, Administration, Inventory
-- Settings:       restaurant.name = 'Wildflour Café + Bakery',
--                 restaurant.timezone = 'Asia/Manila',
--                 restaurant.currency = 'PHP',
--                 pos.taxRateId = <12% VAT, inclusive>,
--                 pos.serviceChargeRate = 0,
--                 inventory.deductionTrigger = 'paid',
--                 inventory.allowNegativeStock = 'false',
--                 reservation.defaultDuration = 90,
--                 reservation.turnoverBuffer = 15
-- Menu items:     10 categories, ~24 items, prices marked [SAMPLE] in the seeder
--                 and in the seed README — NOT presented as Wildflour's official menu.
-- Recipes:        only items whose ingredient quantities are supplied by the user;
--                 all others remain recipeStatus='missing' by design.
