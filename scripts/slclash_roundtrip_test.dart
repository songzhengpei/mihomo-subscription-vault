// Run only via test-slclash.ps1 in the SlClash Flutter project.
import 'dart:io';
import 'package:drift/native.dart';
import 'package:fl_clash/database/database.dart';
import 'package:fl_clash/enum/enum.dart' show ProfileType;
import 'package:fl_clash/models/profile.dart';
import 'package:fl_clash/services/backup/restore_service.dart';
import 'package:fl_clash/services/backup/unified_backup_service.dart';
import 'package:fl_clash/services/backup/worker_v1_parser.dart';
import 'package:fl_clash/services/unified_backup_export/exporter.dart';
import 'package:fl_clash/services/unified_backup_export/identity.dart';
import 'package:fl_clash/services/unified_backup_export/models.dart';
import 'package:fl_clash/services/unified_backup_export/profile_materializer.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

void main() {
  for (final native in [false, true]) {
    test(
      'restore live Worker ZIP to DB and disk then export with trusted baseline native=$native',
      () async {
        final dir = Platform.environment['VAULT_CROSS_DIR']!;
        final input = await File(
          p.join(dir, native ? 'native.zip' : 'worker.zip'),
        ).readAsBytes();
        final archive = const WorkerV1Parser().parse(input);
        final temp = await Directory.systemTemp.createTemp('vault-cross-');
        final db = Database(NativeDatabase.memory());
        addTearDown(() async {
          await db.close();
          await temp.delete(recursive: true);
        });
        final profilesDir = p.join(temp.path, 'profiles');
        final snapshot = p.join(temp.path, 'baseline.zip');
        final result = await UnifiedBackupService(
          database: db,
          paths: RestorePaths(
            profilesDirectory: profilesDir,
            scriptsDirectory: p.join(temp.path, 'scripts'),
            workerUnifiedArchivePath: snapshot,
          ),
        ).restoreBytes(input, override: true);
        final profiles = await db.profilesDao.query().get();
        expect(profiles, hasLength(3));
        final items = (archive.profilesYaml['items'] as List).cast<Map>();
        expect(
          profiles.map((profile) => profile.id),
          items.map(
            (item) =>
                int.parse((item['uid'] as String).substring(1), radix: 16),
          ),
          reason: 'SlClash database must preserve the Worker profile order',
        );
        final current = archive.profilesYaml['current'] as String;
        expect(
          result.currentProfileId,
          int.parse(current.substring(1), radix: 16),
        );
        if (!native) expect(current, 'R10000001');
        if (native) {
          expect(archive.manifest.raw['formatVersion'], 2);
          // Stand in for the first Mihomo refresh of its two Provider caches.
          for (final slug in ['flower', 'imm']) {
            final cache = File(
              p.join(profilesDir, 'proxy_providers', '$slug.yaml'),
            );
            await cache.create(recursive: true);
            await cache.writeAsBytes(
              archive.files['providers/$slug/provider.yaml']!,
            );
          }
        }
        expect(await File(snapshot).readAsBytes(), input);
        final output = <UnifiedExportProfile>[];
        for (final (index, profile) in profiles.indexed) {
          final item = items[index];
          final uid = item['uid'] as String;
          final id = profile.id;
          expect(profile.label, item['name']);
          expect(profile.url, item['url']);
          expect(
            profile.url,
            startsWith('$unifiedBackupCustomBaseUrl/config/'),
          );
          expect(profile.autoUpdate, item['option']['allow_auto_update']);
          expect(
            profile.autoUpdateDuration.inMinutes,
            item['option']['update_interval'],
          );
          final bytes = await File(
            p.join(profilesDir, '$id.yaml'),
          ).readAsBytes();
          expect(bytes, archive.files['profiles/$uid.yaml']);
          final materialized = await materializeProfileForUnifiedExport(
            profileId: id,
            profileBytes: bytes,
            profilesDirectory: profilesDir,
          );
          output.add(
            UnifiedExportProfile(
              androidId: id,
              name: profile.realLabel,
              sourceUrl: profile.url,
              yaml: materialized.yaml,
              providerSourceYaml: materialized.providerSourceYaml,
              externalProvidersFlattened:
                  materialized.externalProvidersFlattened,
              updated: profile.lastUpdateDate!.millisecondsSinceEpoch ~/ 1000,
              autoUpdate: profile.realAutoUpdate,
              localFile: profile.type == ProfileType.file,
              subscriptionInfo: profile.subscriptionInfo == null
                  ? null
                  : {
                      'upload': profile.subscriptionInfo!.upload,
                      'download': profile.subscriptionInfo!.download,
                      'total': profile.subscriptionInfo!.total,
                      'expire': profile.subscriptionInfo!.expire,
                    },
              updateIntervalMinutes: profile.autoUpdateDuration.inMinutes,
            ),
          );
        }
        final bytes = const UnifiedV1Exporter().build(
          UnifiedExportInput(
            profiles: output,
            currentAndroidId: result.currentProfileId,
            trustedArchive: await File(snapshot).readAsBytes(),
            generatorVersion: '1.0.0',
          ),
        );
        await File(
          p.join(dir, native ? 'native-returned.zip' : 'returned.zip'),
        ).writeAsBytes(bytes);
        expect(
          const WorkerV1Parser().parse(bytes).profilesYaml['current'],
          current,
        );
      },
    );
  }
}
