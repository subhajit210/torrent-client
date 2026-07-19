-- CreateTable
CREATE TABLE "Download" (
    "id" SERIAL NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "infoHash" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "totalSizeBytes" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Download_pkey" PRIMARY KEY ("id")
);
