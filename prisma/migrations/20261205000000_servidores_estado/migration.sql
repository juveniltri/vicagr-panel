-- AlterTable
ALTER TABLE "Servidor" ADD COLUMN     "contenedores" INTEGER,
ADD COLUMN     "metricas" JSONB,
ADD COLUMN     "preparadoEn" TIMESTAMP(3);
