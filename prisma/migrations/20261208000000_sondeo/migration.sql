-- AlterEnum
ALTER TYPE "OrigenDeploy" ADD VALUE 'sondeo';

-- AlterTable
ALTER TABLE "Proyecto" ADD COLUMN     "shaSondeado" TEXT;

-- AlterTable
ALTER TABLE "ConfiguracionDeploy" ADD COLUMN     "sondeoMinutos" INTEGER NOT NULL DEFAULT 2;
