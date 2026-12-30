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

    @Query("SELECT * FROM emergencies ORDER BY createdAt DESC")
    List<EmergencyEntity> getAllEmergencies();

    @Query("SELECT * FROM emergencies WHERE emergencyId = :emergencyId LIMIT 1")
    EmergencyEntity findEmergencyById(String emergencyId);

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    void insertMessage(MessageEntity message);

    @Query("SELECT * FROM messages WHERE messageId = :messageId LIMIT 1")
    MessageEntity findMessageById(String messageId);

    @Query("SELECT * FROM messages WHERE emergencyId = :emergencyId ORDER BY timestamp ASC")
    List<MessageEntity> getMessagesForEmergency(String emergencyId);

    @Query("SELECT * FROM messages WHERE synced = 0 ORDER BY timestamp ASC")
    List<MessageEntity> getPendingMessages();

    @Query("UPDATE messages SET acknowledgementStatus = :ackStatus WHERE messageId = :messageId")
    void updateMessageAcknowledgement(String messageId, String ackStatus);

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertDevice(DeviceEntity device);

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertRelayItem(RelayQueueEntity item);

    @Query("SELECT * FROM relay_queue WHERE messageId = :messageId LIMIT 1")
    RelayQueueEntity findRelayItemByMessageId(String messageId);

    @Query("SELECT * FROM relay_queue ORDER BY hopCount ASC")
    List<RelayQueueEntity> getAllRelayQueue();

    @Query("SELECT * FROM relay_queue WHERE status IN ('queued', 'sending') AND attempts < 5 AND (expiryTimestamp = 0 OR expiryTimestamp > :now) ORDER BY hopCount ASC")
    List<RelayQueueEntity> getActiveRelayQueue(long now);

    @Query("UPDATE relay_queue SET status = :status, attempts = :attempts WHERE messageId = :messageId")
    void updateRelayStatus(String messageId, String status, int attempts);

    @Query("DELETE FROM relay_queue WHERE expiryTimestamp > 0 AND expiryTimestamp <= :now")
    void deleteExpiredRelayItems(long now);

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    void insertAcknowledgement(AcknowledgementEntity ack);

    @Query("SELECT * FROM acknowledgements WHERE messageId = :messageId ORDER BY acknowledgedAt DESC LIMIT 1")
    AcknowledgementEntity getLatestAcknowledgementForMessage(String messageId);
}
