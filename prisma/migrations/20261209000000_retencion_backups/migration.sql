-- AlterTable
ALTER TABLE "ConfiguracionBackup" ADD COLUMN     "avisoNoEjecutadaEn" TIMESTAMP(3),
ADD COLUMN     "retencionDiarias" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "retencionMensuales" INTEGER NOT NULL DEFAULT 6,
ADD COLUMN     "retencionSemanales" INTEGER NOT NULL DEFAULT 4;
