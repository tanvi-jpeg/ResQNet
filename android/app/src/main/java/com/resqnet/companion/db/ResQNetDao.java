package com.resqnet.companion.db;

import androidx.room.Dao;
import androidx.room.Insert;
import androidx.room.OnConflictStrategy;
import androidx.room.Query;
import java.util.List;

@Dao
public interface ResQNetDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    void insertEmergency(EmergencyEntity emergency);

    @Query("SELECT * FROM emergencies WHERE synced = 0 ORDER BY createdAt DESC")
    List<EmergencyEntity> getPendingEmergencies();

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    void insertMessage(MessageEntity message);

    @Query("SELECT * FROM messages WHERE messageId = :messageId LIMIT 1")
    MessageEntity findMessageById(String messageId);

    @Query("SELECT * FROM messages WHERE synced = 0 ORDER BY timestamp ASC")
    List<MessageEntity> getPendingMessages();

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertDevice(DeviceEntity device);

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertRelayItem(RelayQueueEntity item);

    @Query("SELECT * FROM relay_queue WHERE status = 'queued' AND expiryTimestamp > :now")
    List<RelayQueueEntity> getActiveRelayQueue(long now);

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertAcknowledgement(AcknowledgementEntity ack);
}
