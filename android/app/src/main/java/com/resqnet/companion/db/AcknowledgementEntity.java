package com.resqnet.companion.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity(tableName = "acknowledgements")
public class AcknowledgementEntity {
    @PrimaryKey
    @NonNull
    public String messageId = "";
    public String emergencyId;
    public String status;
    public long acknowledgedAt;
}
