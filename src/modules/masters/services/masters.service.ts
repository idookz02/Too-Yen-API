import { mastersRepository } from "../repositories/masters.repository";
import { BUCKETS, storageService } from "../../../shared/services/storage.service";
import type { MasterTypeParam } from "../dto/masters.dto";

export class MastersService {
  /** GET /master/{type} — active dropdown entries (doc/api/06-admin-master.md). */
  async listActive(type: MasterTypeParam) {
    const rows = await mastersRepository.listActive(type);
    return {
      data: rows.map((r) => ({
        id: r.id,
        name: r.name,
        is_active: r.isActive,
        icon_url: r.iconPath
          ? storageService.publicUrl(BUCKETS.masterIcons, r.iconPath)
          : null,
        created_at: r.createdAt.toISOString(),
        ...(r.minPoints !== undefined ? { min_points: r.minPoints } : {}),
      })),
    };
  }
}

export const mastersService = new MastersService();
