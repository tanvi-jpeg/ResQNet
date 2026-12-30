package com.resqnet.companion.db;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.room.Database;
import androidx.room.Room;
import androidx.room.RoomDatabase;
import androidx.room.migration.Migration;
import androidx.sqlite.db.SupportSQLiteDatabase;

@Database(
        entities = {
                EmergencyEntity.class,
                MessageEntity.class,
                DeviceEntity.class,
                RelayQueueEntity.class,
                AcknowledgementEntity.class
        },
        version = 2,
        exportSchema = false
)
public abstract class ResQNetDatabase extends RoomDatabase {
    private static volatile ResQNetDatabase INSTANCE;

    public static final Migration MIGRATION_1_2 = new Migration(1, 2) {
        @Override
        public void migrate(@NonNull SupportSQLiteDatabase database) {
            database.execSQL("ALTER TABLE emergencies ADD COLUMN locationStatus TEXT");
            database.execSQL("ALTER TABLE relay_queue ADD COLUMN sourceDeviceAddress TEXT");
        }
    };

    public abstract ResQNetDao dao();

    public static ResQNetDatabase getInstance(Context context) {
        if (INSTANCE == null) {
            synchronized (ResQNetDatabase.class) {
                if (INSTANCE == null) {
                    INSTANCE = Room.databaseBuilder(
                            context.getApplicationContext(),
                            ResQNetDatabase.class,
                            "resqnet_offline.db"
                    ).addMigrations(MIGRATION_1_2).build();
                }
            }
        }
        return INSTANCE;
    }
}
