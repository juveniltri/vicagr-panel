-- CreateTable
CREATE TABLE "Servidor" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "puerto" INTEGER NOT NULL DEFAULT 22,
    "usuario" TEXT NOT NULL,
    "credencialId" TEXT NOT NULL,
    "hostKeyTipo" TEXT NOT NULL,
    "hostKeyClave" TEXT NOT NULL,
    "ultimoContactoEn" TIMESTAMP(3),
    "ultimoError" TEXT,
    "dockerVersion" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Servidor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Servidor_nombre_key" ON "Servidor"("nombre");

-- AddForeignKey
ALTER TABLE "Servidor" ADD CONSTRAINT "Servidor_credencialId_fkey" FOREIGN KEY ("credencialId") REFERENCES "Credencial"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
