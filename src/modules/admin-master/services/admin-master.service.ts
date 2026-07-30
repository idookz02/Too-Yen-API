import {
  adminMasterRepository,
  type AdminMasterRepository,
  type MasterRow,
} from "../repositories/admin-master.repository";
import { badRequest, conflict, notFound } from "../../../shared/utils/errors";
import {
  BUCKETS,
  buildObjectPath,
  storageService,
  type StorageService,
} from "../../../shared/services/storage.service";
import {
  mediaProcessingService,
  type MediaProcessingService,
} from "../../../shared/services/media-processing.service";
import type { MasterTypeParam } from "../../masters/dto/masters.dto";
import { MASTER_TYPES } from "../../masters/dto/masters.dto";
import type { CreateMasterInput, UpdateMasterInput } from "../dto/admin-master.dto";

export type AdminMasterServiceDeps = {
  repo?: AdminMasterRepository;
  storage?: Pick<StorageService, "upload" | "remove" | "publicUrl">;
  media?: Pick<MediaProcessingService, "processImage">;
};

export class AdminMasterService {
  private readonly repo: AdminMasterRepository;
  private readonly storage: NonNullable<AdminMasterServiceDeps["storage"]>;
  private readonly media: NonNullable<AdminMasterServiceDeps["media"]>;

  constructor(deps: AdminMasterServiceDeps = {}) {
    this.repo = deps.repo ?? adminMasterRepository;
    this.storage = deps.storage ?? storageService;
    this.media = deps.media ?? mediaProcessingService;
  }

  // GET /admin/master/types
  types() {
    return { types: [...MASTER_TYPES] };
  }

  // GET /admin/master/{type}?include_inactive=
  async list(type: MasterTypeParam, includeInactive?: boolean | "true" | "false") {
    const include = includeInactive === true || includeInactive === "true";
    const rows = await this.repo.list(type, include);
    return { data: rows.map((r) => this.mapItem(type, r)) };
  }

  // POST /admin/master/{type} — 201; inactive name match reactivates (ADR-003)
  async create(type: MasterTypeParam, input: CreateMasterInput) {
    if (type === "tiers" && input.min_points === undefined) {
      throw badRequest("min_points is required for tiers", "VALIDATION_ERROR");
    }

    const existing = await this.repo.findByName(type, input.name);
    if (existing?.isActive) {
      throw conflict(`"${input.name}" already exists`, "DUPLICATE_ENTRY");
    }

    if (type === "tiers" && input.min_points !== undefined) {
      const dup = await this.repo.findByMinPoints(input.min_points, existing?.id);
      if (dup) {
        throw conflict(`min_points ${input.min_points} already exists`, "DUPLICATE_ENTRY");
      }
    }

    let id: number;
    if (existing) {
      // reactivate instead of creating a new row (ADR-003)
      await this.repo.update(type, existing.id, {
        isActive: true,
        name: input.name,
        minPoints: input.min_points,
      });
      id = existing.id;
    } else {
      id = await this.repo.insert(type, { name: input.name, minPoints: input.min_points });
    }

    if (type === "tiers") await this.repo.recalcAllUserTiers(); // decision 2026-07-10
    const row = await this.repo.findById(type, id);
    if (!row) throw new Error(`master ${type}/${id} vanished after write`);
    return this.mapItem(type, row);
  }

  // PATCH /admin/master/{type}/{id}
  async update(type: MasterTypeParam, id: number, input: UpdateMasterInput) {
    const current = await this.repo.findById(type, id);
    if (!current) throw notFound("Entry not found", "ENTRY_NOT_FOUND");

    if (input.name !== undefined) {
      const dup = await this.repo.findByName(type, input.name);
      if (dup && dup.id !== id) {
        throw conflict(`"${input.name}" already exists`, "DUPLICATE_ENTRY");
      }
    }
    if (type === "tiers" && input.min_points !== undefined) {
      const dup = await this.repo.findByMinPoints(input.min_points, id);
      if (dup) {
        throw conflict(`min_points ${input.min_points} already exists`, "DUPLICATE_ENTRY");
      }
    }

    await this.repo.update(type, id, { name: input.name, minPoints: input.min_points });
    if (type === "tiers") await this.repo.recalcAllUserTiers(); // ADR-012
    const row = await this.repo.findById(type, id);
    if (!row) throw new Error(`master ${type}/${id} vanished after update`);
    return this.mapItem(type, row);
  }

  // DELETE /admin/master/{type}/{id} — soft delete (ADR-003) → 204
  async softDelete(type: MasterTypeParam, id: number) {
    const current = await this.repo.findById(type, id);
    if (!current) throw notFound("Entry not found", "ENTRY_NOT_FOUND");
    await this.repo.update(type, id, { isActive: false });
    if (type === "tiers") await this.repo.recalcAllUserTiers(); // decision 2026-07-10
  }

  // PATCH /admin/master/{type}/{id}/status — toggle is_active (reactivate / deactivate).
  // Names stay unique by invariant (create/update block dups), so no dup check needed —
  // this only flips the flag, like softDelete does in reverse.
  async setStatus(type: MasterTypeParam, id: number, isActive: boolean) {
    const current = await this.repo.findById(type, id);
    if (!current) throw notFound("Entry not found", "ENTRY_NOT_FOUND");

    if (current.isActive !== isActive) {
      await this.repo.update(type, id, { isActive });
      if (type === "tiers") await this.repo.recalcAllUserTiers(); // ADR-012
    }

    const row = await this.repo.findById(type, id);
    if (!row) throw new Error(`master ${type}/${id} vanished after status change`);
    return this.mapItem(type, row);
  }

  // PUT /admin/master/{type}/{id}/icon — replaces any existing icon (ADR-009)
  async setIcon(type: MasterTypeParam, id: number, file: File) {
    const current = await this.repo.findById(type, id);
    if (!current) throw notFound("Entry not found", "ENTRY_NOT_FOUND");
    const previous = current.iconPath; // read before the write, not after

    const processed = await this.media.processImage(file, "masterIcon");
    // {type}/{id}/ prefix: ids collide across the 7 master tables
    const path = await this.storage.upload(
      BUCKETS.masterIcons,
      buildObjectPath(`${type}/${id}`, processed),
      processed,
    );
    await this.repo.setIconPath(type, id, path);
    if (previous) await this.storage.remove(BUCKETS.masterIcons, [previous]);

    const row = await this.repo.findById(type, id);
    if (!row) throw new Error(`master ${type}/${id} vanished after icon upload`);
    return this.mapItem(type, row);
  }

  // DELETE /admin/master/{type}/{id}/icon → 204; no-op when there is no icon
  async deleteIcon(type: MasterTypeParam, id: number) {
    const current = await this.repo.findById(type, id);
    if (!current) throw notFound("Entry not found", "ENTRY_NOT_FOUND");
    const previous = current.iconPath; // read before the write, not after
    if (!previous) return;
    await this.repo.setIconPath(type, id, null);
    await this.storage.remove(BUCKETS.masterIcons, [previous]);
  }

  private mapItem(type: MasterTypeParam, row: MasterRow) {
    return {
      id: row.id,
      name: row.name,
      is_active: row.isActive,
      in_use_count: row.inUseCount,
      used: row.inUseCount > 0,
      icon_url: row.iconPath
        ? this.storage.publicUrl(BUCKETS.masterIcons, row.iconPath)
        : null,
      created_at: row.createdAt.toISOString(),
      ...(type === "tiers" && row.minPoints != null ? { min_points: row.minPoints } : {}),
    };
  }
}

export const adminMasterService = new AdminMasterService();
