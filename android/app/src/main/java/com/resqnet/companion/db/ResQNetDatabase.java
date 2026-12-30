package com.resqnet.companion.db;

import android.content.Context;
import androidx.room.Database;
import androidx.room.Room;
import androidx.room.RoomDatabase;

@Database(
        entities = {
                EmergencyEntity.class,
                MessageEntity.class,
                DeviceEntity.class,
                RelayQueueEntity.class,
                AcknowledgementEntity.class
        },
        version = 1,
        exportSchema = false
)
public abstract class ResQNetDatabase extends RoomDatabase {
    private static volatile ResQNetDatabase INSTANCE;

    public abstract ResQNetDao dao();

    public static ResQNetDatabase getInstance(Context context) {
        if (INSTANCE == null) {
            synchronized (ResQNetDatabase.class) {
                if (INSTANCE == null) {
                    INSTANCE = Room.databaseBuilder(
                            context.getApplicationContext(),
                            ResQNetDatabase.class,
                            "resqnet_offline.db"
                    ).build();
                }
            }
        }
        return INSTANCE;
    }
}
